// Fixed archive projection for the route-less Rig connector. No arbitrary filters,
// documents, paths, attachment links, or ERP response bodies cross this boundary.
import {smallFrappeJson} from './rig-frappe-actor.mjs';
const key=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,240}$/.test(v);
const rigName=v=>typeof v==='string'&&/^Rig (?:0[1-9]|1[0-2])$/.test(v);
const date=v=>typeof v==='string'&&/^20\d\d-\d\d-\d\d$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const text=(v,max)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f\u007f]/u.test(v);
const repairProof=/; Archive SHA-256 [a-f0-9]{64}; historical event (20\d\d-\d\d-\d\d)\./;
const fields={pms:['rig','title','doc_kind','revision','document_file'],repair:['rig','equipment','repair_date','repair_note']};
const limit=8;
export function createHostingRigArchiveReader({tenant,erpOrigin,exactNames,getErpLink,request=fetch,mark=()=>{}}={}){
 const site=new URL(erpOrigin);
 if(!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||site.protocol!=='https:'||site.href!==site.origin+'/'||site.port||
 !Array.isArray(exactNames)||exactNames.length<1||exactNames.length>12||!exactNames.every(rigName)||new Set(exactNames).size!==exactNames.length||typeof getErpLink!=='function')throw Error('Rig archive projection is not configured');
 const allowed=new Set(exactNames);
 const read=async ({ctype,fields,filters,order,auth})=>{
  const url=new URL('/api/resource/'+encodeURIComponent(ctype),site);
  for(const [k,v] of Object.entries({fields:JSON.stringify(fields),filters:JSON.stringify(filters),order_by:order,limit_page_length:String(limit)}))url.searchParams.set(k,v);
  const result=await request(url,{method:'GET',headers:{Accept:'application/json',Authorization:auth},redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!result.ok||result.redirected||!/^application\/json(?:\s*;|$)/i.test(result.headers.get('Content-Type')??''))throw Error('native archive unavailable');
  const rows=(await smallFrappeJson(result,65536))?.data;
  if(!Array.isArray(rows)||rows.length>limit)throw Error('unexpected archive page');
  return rows;
 };
 return async q=>{
  if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).length!==4||q.tenant!==tenant||q.point!=='archive-v1'||q.doctype!=='Rig Archive'||!allowed.has(q.name)){mark('scope_rejected');return null;}
  try{
   const rig=q.name,link=await getErpLink(tenant);
   if(!link||link.site_url?.replace(/\/$/,'')!==site.origin||!key(link.api_key)||!key(link.api_secret)){mark('erp_credential_invalid');return null;}
   const auth=`token ${link.api_key}:${link.api_secret}`;
   const [docs,repairs]=await Promise.all([
    read({ctype:'Controlled Document',fields:fields.pms,filters:[['rig','=',rig],['doc_kind','=','Inspection report'],['revision','=','Not stated in source'],['title','like',`${rig} PMS %`],['document_file','like','/private/files/rig-%']],order:'creation desc',auth}),
    read({ctype:'Repair Log',fields:fields.repair,filters:[['rig','=',rig],['repair_note','like','%; Archive SHA-256 %; historical event %']],order:'repair_date desc',auth}),
   ]);
   const rows=[];
   for(const d of docs){
    if(d?.rig!==rig||d.doc_kind!=='Inspection report'||d.revision!=='Not stated in source'||typeof d.title!=='string'||typeof d.document_file!=='string')continue;
    if(!new RegExp(`^/private/files/rig-${rig.slice(-2)}-[a-f0-9]{18}\\.docx$`).test(d.document_file))continue;
    const [prefix,title,when,...other]=d.title.split(' | ');
    if(other.length||![`${rig} PMS inspection`,`${rig} PMS checklist`].includes(prefix)||!date(when)||!text(title,120))continue;
    rows.push({kind:'pms',rig,title,date:when});
   }
   for(const r of repairs){
    if(r?.rig!==rig||!date(r.repair_date)||!text(r.equipment,120)||typeof r.repair_note!=='string'||repairProof.exec(r.repair_note)?.[1]!==r.repair_date)continue;
    rows.push({kind:'repair',rig,title:r.equipment,date:r.repair_date});
   }
   mark('completed');return {version:1,rig,rows:rows.sort((a,b)=>b.date.localeCompare(a.date)).slice(0,limit)};
  }catch{mark('erp_request_failed');return null;}
 };
}
