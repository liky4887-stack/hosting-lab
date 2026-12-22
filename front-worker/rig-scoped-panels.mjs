// The records/password gate is additional to the individual actor session.
// This Worker does not accept browser-selected roles or ERP credentials.
const root = '/api/rig-records/slots/';
const patterns = /^\/api\/rig-records\/slots\/(?:[1-9]|1[0-2])(?:\/(?:media\/(?:portrait|wide)|panels\/p(?:0[1-9]|1[0-9]|2[01])))?$/;
const point = /^p(?:0[1-9]|1[0-9]|2[01])$/;
export const isScopedRigRoute = path => patterns.test(path);

export function actorCookie(request) {
 const parts = (request.headers.get('Cookie') || '').split(';').map(x => x.trim()).filter(x => x.startsWith('__Host-rig_actor='));
 if (parts.length !== 1) return null;
 return /^__Host-rig_actor=[a-zA-Z0-9_-]{32,512}$/.test(parts[0]) ? parts[0] : null;
}
function panel(r, reply) {
 if (!Array.isArray(r?.fields) || r.fields.length > 20) return reply({error:'panel_unavailable'},502);
 if (!r.fields.every(x => x && typeof x.label === 'string' && x.label.trim() && x.label.length <= 80 &&
   typeof x.value === 'string' && x.value.length <= 1500)) return reply({error:'panel_unavailable'},502);
 return reply({fields:r.fields.map(({label,value})=>({label,value})),write:false});
}

async function cappedBytes(response,max) {
 if (!response.body || Number(response.headers?.get('Content-Length'))>max) throw new Error('invalid body');
 const reader=response.body.getReader();const pieces=[];let total=0;
 try {
  for(;;){const {done,value}=await reader.read();if(done)break;total+=value.length;
   if(total>max){await reader.cancel();throw new Error('too large');}pieces.push(value);}
 } finally {reader.releaseLock();}
 const bytes=new Uint8Array(total);let offset=0;
 for(const p of pieces){bytes.set(p,offset);offset+=p.length;}
 return bytes;
}

const artHeaders = Object.freeze({'Content-Type':'image/webp','Cache-Control':'no-store, private','Vary':'Cookie',
 'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff'});

async function readArtwork(store,art,variant,reply) {
 if (!art||!store?.get||typeof art.key!=='string'||!new RegExp(`^rig-private/[a-z0-9][a-z0-9-]{0,47}/${variant}\\.webp$`).test(art.key)||
      !Number.isSafeInteger(art.size)||art.size<1||art.size>1_500_000||!(/^[a-f0-9]{64}$/).test(art.sha256??''))return reply({error:'not_found'},404);
 try {
  const object=await store.get(art.key);
  if (!object?.body||object.size!==art.size) return reply({error:'not_found'},404);
  const bytes=await cappedBytes(object,art.size);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
  if (digest!==art.sha256) return reply({error:'artwork_unavailable'},502);
  return new Response(bytes,{headers:artHeaders});
 } catch { return reply({error:'artwork_unavailable'},502); }
}

async function scopedRequest(request,env,suffix,max) {
 const actor=actorCookie(request);
 if(!actor)return {status:401};
 if(typeof env.RIG_SCOPED_PANELS?.fetch!=='function')return {status:502};
 const response=await env.RIG_SCOPED_PANELS.fetch(new Request(`https://rig-panels.internal/v1/slots${suffix}`,{
  headers:{Cookie:actor,Accept:'application/json'},redirect:'manual',
 }));
 if([401,403,404].includes(response.status))return {status:response.status};
 if(!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')||''))return {status:502};
 return {status:200,data:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await cappedBytes(response,max)))};
}
export async function scopedRigSlots(request,env) {
 try {
  const {status,data}=await scopedRequest(request,env,'',4096);
  if([401,403,404].includes(status))return {slots:[],individualAccess:'required'};
  if(status!==200||!Array.isArray(data?.slots)||data.slots.length>12||new Set(data.slots).size!==data.slots.length||data.slots.some(v=>!Number.isSafeInteger(v)||v<1||v>12))return {slots:[],individualAccess:'unavailable'};
  return {slots:data.slots,individualAccess:'verified',...(Number.isSafeInteger(data.expiresAt)?{expiresAt:data.expiresAt}:{})};
 }catch{return {slots:[],individualAccess:'unavailable'};}
}
export async function scopedRigRoute(request, env, reply) {
 const url = new URL(request.url), suffix = url.pathname.slice(root.length), [id, kind, variant] = suffix.split('/');
 if (!isScopedRigRoute(url.pathname) || url.search) return reply({error:'not_found'},404);
 try {
  const {status,data}=await scopedRequest(request,env,`/${suffix}`,kind==='panels'?150000:4096);
  if([401,403,404].includes(status))return reply({error:'not_found'},404);
  if(status!==200)return reply({error:'panel_unavailable'},502);
  if(kind==='media')return readArtwork(env.RIG_APPROVED_SCENE_MEDIA,data?.asset,variant,reply);
  if(kind==='panels')return panel(data,reply);
  if(data?.slot!==Number(id))return reply({error:'not_found'},404);
  if(data.status==='pending_real')return reply({slot:Number(id),status:'pending_real'});
  if(data.status!=='linked'||typeof data.hasArt!=='boolean'||!Array.isArray(data.points)||data.points.length>21||
    new Set(data.points).size!==data.points.length||!data.points.every(x=>typeof x==='string'&&point.test(x)))return reply({error:'not_found'},404);
  return reply({slot:Number(id),status:'linked',points:data.points,hasArt:data.hasArt});
 }catch{return reply({error:'panel_unavailable'},502);}
}
