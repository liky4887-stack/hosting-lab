// Read-only constructor for an operator-approved, tenant-owned manifest. No inference,
// provider fetches, defaults, or public registration. The caller owns approval provenance.
import {scopedPanelSpecs} from './scoped-rig-panels.mjs';
const tenantId=/^[a-z][a-z0-9-]{1,39}$/;
const validName=v=>typeof v==='string'&&v.length>0&&v.length<=140&&v===v.trim()&&!/[\u0000-\u001f\u007f]/.test(v);
const plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const keys=(v,allowed)=>Object.keys(v).every(k=>allowed.includes(k));
const invalid=()=>{throw new Error('Invalid approved Rig slot manifest.');};
export function createApprovedSlotResolver({tenant,manifest}={}){
 if(!tenantId.test(tenant??'')||!plain(manifest)||!keys(manifest,['version','tenant','slots'])||
  manifest.version!==1||manifest.tenant!==tenant||!Array.isArray(manifest.slots)||manifest.slots.length>12)invalid();
 const bySlot=new Map(), rigs=new Set(), rigBoundRecords=new Set();
 for(const entry of manifest.slots){
  if(!plain(entry)||!keys(entry,['slot','rig','points','records'])||!Number.isSafeInteger(entry.slot)||entry.slot<1||entry.slot>12||
   bySlot.has(entry.slot)||!validName(entry.rig)||rigs.has(entry.rig)||!Array.isArray(entry.points)||!entry.points.length||
   new Set(entry.points).size!==entry.points.length||!entry.points.every(k=>typeof k==='string'&&Object.hasOwn(scopedPanelSpecs,k))||!plain(entry.records))invalid();
  const records=Object.create(null), claimedHere=new Set();
  for(const [p,n] of Object.entries(entry.records)){
   if(p==='p01'||!entry.points.includes(p)||!validName(n))invalid();
   const spec=scopedPanelSpecs[p];
   if(spec.relation==='rig') {
    const key=JSON.stringify([spec.doctype,n]);
    if(rigBoundRecords.has(key))invalid();
    claimedHere.add(key);
   }
   records[p]=n;
  }
  // Child-backed panels cannot use a different parent report ID from the chosen shift log.
  if(new Set(['p03','p04','p05'].map(p=>records[p]).filter(Boolean)).size>1)invalid();
  for(const key of claimedHere)rigBoundRecords.add(key);
  rigs.add(entry.rig);
  bySlot.set(entry.slot,Object.freeze({tenant,slot:entry.slot,rig:entry.rig,points:Object.freeze([...entry.points]),records:Object.freeze(records)}));
 }
 return async ({tenant:requested,slot,actor}={})=>{
  if(requested!==tenant||actor?.tenant!==tenant||!validName(actor.identity)) return null;
  return bySlot.get(slot)??null;
 };
}
