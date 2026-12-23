// The private connector accepts only the fixed archive projection for an exact rig.
import {smallFrappeJson} from '../../rig-frappe-actor.mjs';
const rig=v=>typeof v==='string'&&/^Rig (?:0[1-9]|1[0-2])$/.test(v);
const title=v=>typeof v==='string'&&v.length>0&&v.length<=120&&!/[\u0000-\u001f\u007f]/u.test(v);
const date=v=>typeof v==='string'&&/^20\d\d-\d\d-\d\d$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export function createRigNativeArchiveRelay({origin,key,tenant,request=fetch}={}){
 const fixed=new URL(origin);
 if(fixed.protocol!=='https:'||fixed.href!==fixed.origin+'/'||fixed.port||!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||!/^[A-Za-z0-9_-]{43,128}$/.test(key??''))throw Error('Private archive connector is not configured');
 const url=new URL('/v1/rig-identity',fixed);
 return async query=>{
  if(!query||Object.getPrototypeOf(query)!==Object.prototype||Object.keys(query).length!==2||query.tenant!==tenant||!rig(query.rig))return null;
  try{
   const r=await request(url,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({tenant,point:'archive-v1',doctype:'Rig Archive',name:query.rig}),redirect:'error',signal:AbortSignal.timeout(7500)});
   if(!r.ok||r.redirected||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('Content-Type')??''))return null;
   const data=await smallFrappeJson(r,12288);
   if(data?.version!==1||data.rig!==query.rig||!Array.isArray(data.rows)||data.rows.length>8||data.rows.some(x=>!x||x.rig!==query.rig||!['pms','repair'].includes(x.kind)||!title(x.title)||!date(x.date)))return null;
   return data.rows.map(({kind,rig,title,date})=>({kind,rig,title,date}));
  }catch{return null;}
 };
}
