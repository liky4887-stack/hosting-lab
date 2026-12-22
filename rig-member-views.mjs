import {createApprovedSlotResolver} from './rig-slot-bindings.mjs';
import {scopedPanelSpecs} from './scoped-rig-panels.mjs';
const own=(o,k)=>Object.hasOwn(o,k);
const plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const keys=(v,raw)=>plain(v)&&Object.keys(v).every(k=>raw.includes(k));
const name=v=>typeof v==='string'&&v.length>0&&v.length<=140&&v===v.trim()&&!/[\u0000-\u001f\u007f]/.test(v);
const slot=v=>Number.isSafeInteger(v)&&v>=1&&v<=12;
const points=v=>Array.isArray(v)&&new Set(v).size===v.length&&v.every(k=>typeof k==='string'&&own(scopedPanelSpecs,k));
const profilePattern=/^[a-z0-9][a-z0-9-]{0,47}$/;
const variants=['wide','portrait'];
// Only candidates for a future verified native, non-posting adapter. This list itself grants nothing.
const sharedBenchCandidates=new Set(['p06','p08','p12','p13','p14','p15','p16','p21']);
const retire=()=>{throw new Error('Invalid private Rig member views configuration.');};
// The full grid contains 12 positions; each signed-in person receives only their configured positions.
// No production config, company data, or assets belong in the repository.
export function createRigMemberViewResolver({tenant,slots,members,artwork,requireExactItems=false}={}){
 if(!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||!Array.isArray(slots)||slots.length!==12||!Array.isArray(members)||!plain(artwork))retire();
 const statuses=new Map(),linkedPoints=new Map(),linkedSlots=new Map();const configured=[];
 for(const s of slots){
  if(!plain(s)||!slot(s.slot)||statuses.has(s.slot)||!['pending_real','linked'].includes(s.status))retire();
  if(s.status==='linked'){
   if(!keys(s,['slot','status','rig','points','records']))retire();
   const {status,...data}=s;configured.push(data);linkedPoints.set(s.slot,s.points);linkedSlots.set(s.slot,data);
  }else if(!keys(s,['slot','status']))retire();
  statuses.set(s.slot,s.status);
 }
 const resolveApproved=createApprovedSlotResolver({tenant,manifest:{version:1,tenant,slots:configured}});
 const media=new Map();
 for(const [profile,images] of Object.entries(artwork)){
  if(!profilePattern.test(profile)||!keys(images,variants)||Object.keys(images).length!==2)retire();
  const asset={};for(const v of variants){
   const s=images[v];
   if(!keys(s,['key','size','sha256'])||s.key!==`rig-private/${profile}/${v}.webp`||!Number.isSafeInteger(s.size)||s.size<1||s.size>1_500_000||!(/^[a-f0-9]{64}$/).test(s.sha256??''))retire();
   asset[v]=Object.freeze({...s});
  }
  media.set(profile,Object.freeze(asset));
 }
 const memberByName=new Map();
 for(const member of members){
  if(!keys(member,['identity','viewOnly','grants'])||!name(member.identity)||memberByName.has(member.identity)||
   typeof member.viewOnly!=='boolean'||!Array.isArray(member.grants)||member.grants.length>12)retire();
  const grants=new Map();
  for(const g of member.grants){
   if(!keys(g,['slot','points','writePoints','artwork','items'])||!slot(g.slot)||grants.has(g.slot)||!points(g.points)||!points(g.writePoints)||
    !g.writePoints.every(p=>g.points.includes(p)&&sharedBenchCandidates.has(p))||(member.viewOnly&&g.writePoints.length)||
    (statuses.get(g.slot)==='linked'&&!g.points.every(p=>linkedPoints.get(g.slot).includes(p)))||
    (g.artwork!==null&&!media.has(g.artwork))||(statuses.get(g.slot)==='pending_real'&&(g.points.length||g.artwork!==null)))retire();
   const items=new Map();const slotData=linkedSlots.get(g.slot);
   if(g.items!==undefined||requireExactItems){
    if(!Array.isArray(g.items)||g.items.length>21)retire();
    for(const rule of g.items){
     if(!keys(rule,['point','name','view','edit'])||!g.points.includes(rule.point)||items.has(rule.point)||!name(rule.name)||
        typeof rule.view!=='boolean'||typeof rule.edit!=='boolean'||(!rule.view&&!rule.edit)||rule.edit&&!rule.view||
        (rule.point==='p01'?slotData?.rig:slotData?.records?.[rule.point])!==rule.name||rule.edit!==g.writePoints.includes(rule.point))retire();
     items.set(rule.point,Object.freeze({...rule}));
    }
    if(g.writePoints.some(p=>items.get(p)?.edit!==true))retire();
   }
   grants.set(g.slot,Object.freeze({...g,points:Object.freeze([...g.points]),writePoints:Object.freeze([...g.writePoints]),items}));
  }
  memberByName.set(member.identity,grants);
 }
 const grantMap=actor=>actor?.tenant===tenant&&name(actor.identity)&&Array.isArray(actor.points)?memberByName.get(actor.identity):null;
 return Object.freeze({
  isApprovedMember:({tenant:requested,identity}={})=>requested===tenant&&memberByName.has(identity),
  readApprovedPoints:({tenant:requested,identity}={})=>{
   const granted=requested===tenant&&memberByName.get(identity);
   return granted?[...new Set([...granted.values()].flatMap(g=>g.points))].sort():[];
  },
  listSlots:({actor,tenant:requested})=>requested===tenant?[...(grantMap(actor)?.keys()??[])].sort((a,b)=>a-b):[],
  getApprovedSlot:async ({actor,tenant:requested,slot:selected})=>{
   const grant=requested===tenant&&grantMap(actor)?.get(selected);if(!grant)return null;
   const status=statuses.get(selected);if(status==='pending_real')return Object.freeze({tenant,slot:selected,status});
   const record=await resolveApproved({tenant,slot:selected,actor});if(!record)return null;
   const allowed=Object.freeze(grant.points.filter(p=>{
    if(!record.points.includes(p)||!actor.points.includes(p))return false;
    const exact=p==='p01'?record.rig:record.records[p];
    return !requireExactItems||!exact||grant.items.get(p)?.view===true;
   }));
   const writePoints=Object.freeze(grant.writePoints.filter(p=>allowed.includes(p)));
   const editTargets=Object.freeze(Object.fromEntries(writePoints.filter(p=>grant.items.has(p)).map(p=>[p,grant.items.get(p).name])));
   return Object.freeze({...record,status,points:allowed,writePoints,...(requireExactItems?{editTargets}:{}),hasArt:grant.artwork!==null,
    media:grant.artwork===null?null:media.get(grant.artwork)});
  },
 });
}
