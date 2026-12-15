import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkpointDigest } from './checkpoint-codec.mjs';

const fault = (status,message) => Object.assign(new Error(message),{status});
const stamp = () => new Date().toISOString();
const validStamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const initial = {version:1,job:null,lastVerified:null};
const active = job => job?.status === 'queued' || job?.status === 'running';
const validJob = job => job === null || uuid(job?.id) && validStamp(job.requestedAt) &&
  ['queued','running','verified','failed'].includes(job.status) && Number.isSafeInteger(job.attempt) && job.attempt >= 0;
const validBackup = item => item === null || ['a','b'].includes(item?.slot) && uuid(item.checkpointId) &&
  validStamp(item.checkpointAt) && validStamp(item.verifiedAt) && /^[a-f0-9]{64}$/.test(item.sha256) &&
  [item.bytes,item.restoreMs].every(n => Number.isSafeInteger(n) && n >= 0);

export function createRecoveryJobs({root,write,archive,drill}) {
  const states = new Map();
  let reserved = false;
  let journalError = false;
  let inFlightJob = null;
  const dir = cid => path.join(root,cid);
  const manifest = cid => path.join(dir(cid),'job.json');
  const artifact = (cid,slot) => path.join(dir(cid),`checkpoint-${slot}.json.gz`);
  const state = cid => states.get(cid) ?? initial;
  const cleanScratch = async cid => {
    // The restore CLI stages alongside its destination. A process interruption
    // can leave a staged sibling behind, limited to this company's job directory.
    for (const name of await fs.readdir(dir(cid))) if (/^restore-drill-[a-f0-9-]+(?:\.restore-[a-f0-9-]+)?$/.test(name)) {
      await fs.rm(path.join(dir(cid),name),{recursive:true,force:true});
    }
  };
  async function cleanSlot(cid,slot) {
    await fs.rm(artifact(cid,slot),{force:true});
    await cleanScratch(cid);
  }
  async function save(cid,next) {
    try { await write(manifest(cid),next); }
    catch (e) { journalError = true; throw e; }
    states.set(cid,next);
  }
  async function run(cid) {
    const { job, lastVerified } = state(cid);
    const running = { ...job, status:'running', attempt:job.attempt+1, startedAt:stamp() };
    const slot = lastVerified?.slot === 'a' ? 'b' : 'a';
    const input = artifact(cid,slot);
    const directory = path.join(dir(cid),`restore-drill-${randomUUID()}`);
    let verified = false;
    let phase = 'capture';
    try {
      await save(cid,{version:1,job:running,lastVerified});
      await cleanSlot(cid,slot);
      const result = await archive(cid);
      if (await checkpointDigest(result.bytes) !== result.sha256) throw new Error('Checkpoint checksum mismatch');
      await fs.writeFile(input,result.bytes,{mode:0o600,flag:'wx'});
      phase = 'restore';
      const before = performance.now();
      await drill({input,directory,tenant:cid,destination:result.destination});
      const restoreMs = Math.round(performance.now()-before);
      if (await checkpointDigest(await fs.readFile(input)) !== result.sha256) throw new Error('Checkpoint changed during restore');
      const verifiedAt = stamp();
      await save(cid,{version:1,job:{...running,status:'verified',finishedAt:verifiedAt},lastVerified:{slot,checkpointId:result.checkpointId,
        checkpointAt:result.checkpointAt,verifiedAt,sha256:result.sha256,bytes:result.bytes.length,restoreMs}});
      verified = true;
    } catch {
      try { await save(cid,{version:1,job:{...running,status:'failed',finishedAt:stamp(),phase},lastVerified}); }
      catch { /* leave durable pending job for next restart, and fail closed in this process */ }
    } finally {
      try {
        await fs.rm(directory,{recursive:true,force:true});
        if (!verified && !journalError) await fs.rm(input,{force:true});
      } catch { /* next run cleans staging; an existing verified artifact is never affected */ }
      inFlightJob=null;
      reserved = false;
    }
  }
  return {
    busy: () => reserved,
    async start(companies) {
      const pending=[];
      for (const cid of companies) {
        try {
          const saved=JSON.parse(await fs.readFile(manifest(cid),'utf8'));
          if (saved.version !== 1 || !validJob(saved.job) || !validBackup(saved.lastVerified)) throw new Error('Invalid recovery journal');
          states.set(cid,saved);
          if (active(saved.job)) pending.push(cid);
          else if (saved.job?.status === 'failed') await cleanSlot(cid,saved.lastVerified?.slot === 'a' ? 'b' : 'a');
          else await cleanScratch(cid);
        } catch (e) { if (e.code !== 'ENOENT') journalError=true; }
      }
      if (pending.length > 1) journalError=true;
      if (!journalError && pending.length) { reserved = true; void run(pending[0]); }
    },
    view(cid) {
      const {job,lastVerified}=state(cid);
      // Internal storage slots and file paths are never output.
      const evidence = lastVerified && {checkpointId:lastVerified.checkpointId,checkpointAt:lastVerified.checkpointAt,
        verifiedAt:lastVerified.verifiedAt,sha256:lastVerified.sha256,bytes:lastVerified.bytes,restoreMs:lastVerified.restoreMs};
      return {job:job && {...job},lastVerified:evidence,busy:reserved,journalError};
    },
    async enqueue(cid) {
      if (journalError) throw fault(503,'سجل عامل الاستعادة غير متاح');
      if (inFlightJob?.cid === cid) { await inFlightJob.accepted; return this.view(cid); }
      if (active(state(cid).job)) return this.view(cid);
      if (reserved) throw fault(429,'عامل الاستعادة مشغول بشركة أخرى');
      reserved=true;
      const job={id:randomUUID(),status:'queued',requestedAt:stamp(),attempt:0};
      const persist = async () => {
        try {
          await fs.mkdir(dir(cid),{mode:0o700,recursive:true});
          await save(cid,{version:1,job,lastVerified:state(cid).lastVerified});
        } catch { throw fault(503,'تعذّر حفظ مهمة الاستعادة'); }
      };
      inFlightJob={cid,accepted:persist()};
      try { await inFlightJob.accepted; }
      catch (e) { inFlightJob=null; reserved=false; throw e; }
      const accepted=this.view(cid);
      void run(cid);
      return accepted;
    },
    async download(cid) {
      const item=state(cid).lastVerified;
      if (!item) throw fault(404,'لا توجد حزمة مجرّبة');
      try {
        const bytes=await fs.readFile(artifact(cid,item.slot));
        if (bytes.length !== item.bytes || await checkpointDigest(bytes) !== item.sha256) throw new Error('Checkpoint checksum mismatch');
        return bytes;
      } catch { throw fault(503,'تعذّر التحقق من الحزمة المحفوظة'); }
    },
  };
}
