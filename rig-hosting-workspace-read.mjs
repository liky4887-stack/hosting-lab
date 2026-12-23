import {smallFrappeJson} from './rig-frappe-actor.mjs';
import {nativeWorkspaceViews,workspaceRole,workspaceText,workspaceDate} from './rig-workspace-projection.mjs';
const credential=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,240}$/.test(v);
const rig=v=>typeof v==='string'&&/^Rig (?:0[1-9]|1[0-2])$/.test(v);
const identifier=v=>workspaceText(v,140)&&v!=='.'&&v!=='..'&&!/[\\/%]/u.test(v);
const view=(key,state,rows=[])=>({key,state,rows});
const text=(v,n)=>{if(!workspaceText(v,n))throw Error('projection validation failed');return v;};
const date=v=>{if(!workspaceDate(v))throw Error('date validation failed');return v;};
const LIMIT=20;
// Exact scope is an operator-curated map, not inferred from the only ERP company,
// an unscoped task table, a display name, or labels supplied by the browser.
export function configuredNativeRigProjects(value,rigs){
 if(typeof value!=='string'||value.length>12000)return null;
 try{
  const entries=JSON.parse(value);
  if(!Array.isArray(entries)||!entries.length||entries.length>LIMIT)return null;
  const result=new Map();
  for(const x of entries){
   if(!x||Object.keys(x).length!==2||!identifier(x.project)||!rigs.has(x.rig)||result.has(x.project))return null;
   result.set(x.project,x.rig);
  }
  return result;
 }catch{return null;}
}
export function createHostingRigWorkspaceReader({tenant,erpOrigin,exactNames,projectScope,getErpLink,request=fetch}={}){
 const site=new URL(erpOrigin);
 if(site.protocol!=='https:'||site.href!==site.origin+'/'||site.port||!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||!Array.isArray(exactNames)||exactNames.length!==12||new Set(exactNames).size!==12||!exactNames.every(rig)||typeof getErpLink!=='function')throw Error('Workspace scope is not configured');
 const rigs=new Set(exactNames),projects=configuredNativeRigProjects(projectScope,rigs);
 const read=async(auth,signal,doctype,fields,filter,order)=>{
  const url=new URL('/api/resource/'+encodeURIComponent(doctype),site);
  url.search=new URLSearchParams({fields:JSON.stringify(fields),filters:JSON.stringify([filter]),order_by:order,limit_page_length:String(LIMIT)}).toString();
  const r=await request(url,{method:'GET',headers:{Accept:'application/json',Authorization:auth},redirect:'error',signal});
  if(!r.ok||r.redirected||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('Content-Type')??''))throw Error('Native list unavailable');
  const records=(await smallFrappeJson(r,32768))?.data;
  if(!Array.isArray(records)||records.length>LIMIT)throw Error('Invalid native list');
  return records;
 };
 const list=async(key,work)=>{
  try{const rows=await work();return view(key,rows.length?'ready':'empty',rows);}
  catch{return view(key,'unavailable');}
 };
 const scope=(allowed,value)=>{if(!allowed.has(value))throw Error('Out-of-scope native result');return value;};
 return async q=>{
  if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).length!==4||q.tenant!==tenant||q.point!=='workspace-v1'||q.doctype!=='Rig Workspace'||!workspaceRole(q.name))return null;
  const role=q.name,keys=nativeWorkspaceViews[role];
  const reply=views=>({version:1,role,views});
  if(role==='operation-manager'&&!projects)return reply(keys.map(k=>view(k,'not_connected')));
  let auth;
  try{const l=await getErpLink(tenant);if(l?.site_url?.replace(/\/$/,'')!==site.origin||!credential(l?.api_key)||!credential(l?.api_secret))throw Error();auth=`token ${l.api_key}:${l.api_secret}`;}
  catch{return reply(keys.map(k=>view(k,'unavailable')));}
  const signal=AbortSignal.timeout(5200);
  if(role==='safety-director')return reply(await Promise.all([
   list('incidents',async()=>(await read(auth,signal,'HSE Incident',['rig','incident_kind','incident_status','incident_date'],['rig','in',[...rigs]],'incident_date desc')).map(x=>({title:text(x.incident_kind,100),detail:`${scope(rigs,x.rig)} · ${text(x.incident_status,80)}`,date:date(x.incident_date)}))),
   list('certificates',async()=>(await read(auth,signal,'Crew Certificate',['rig','certificate_kind','expiry_date'],['rig','in',[...rigs]],'expiry_date asc')).map(x=>({title:text(x.certificate_kind,100),detail:scope(rigs,x.rig),...(x.expiry_date?{date:date(x.expiry_date)}:{})}))),
  ]));
  const projectNames=[...projects.keys()];
  // Revalidate the actual native Project records before asking for related Tasks.
  // A missing, denied or misbound parent is unavailable, not an empty task list.
  try{
   const present=await read(auth,signal,'Project',['name','project_name','status'],['name','in',projectNames],'modified desc');
   if(present.length!==projects.size||new Set(present.map(x=>x.name)).size!==projects.size)throw Error('Scoped native Project is missing');
   const rows=present.map(x=>({title:text(x.project_name,140),detail:`${projects.get(scope(projects,x.name))} · ${text(x.status,80)}`}));
   const tasks=await list('tasks',async()=>(await read(auth,signal,'Task',['subject','status','project'],['project','in',projectNames],'modified desc')).map(x=>({title:text(x.subject,140),detail:`${projects.get(scope(projects,x.project))} · ${text(x.status,80)}`})));
   return reply([tasks,view('projects','ready',rows)]);
  }catch{return reply(keys.map(k=>view(k,'unavailable')));}
 };
}
