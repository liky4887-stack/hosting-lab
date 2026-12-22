// Private service boundary only. Do not mount on the public dashboard.
// trustedCaller must verify identity from the transport, never a client header alone.
const route=/^\/v1\/slots\/([1-9]|1[0-2])\/panels\/(p(?:0[1-9]|1[0-9]|2[01]))\/commands$/;
const actorCookie=/^__Host-rig_actor=([a-zA-Z0-9_-]{32,512})$/;
const cap=32768;
const json=(status,body)=>Response.json(body,{status,headers:{'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff'}});
async function readBody(request){
 const length=request.headers.get('Content-Length');
 if(!request.body || (length!==null&&(!/^\d+$/.test(length)||Number(length)>cap))) throw new Error('invalid_body');
 const reader=request.body.getReader();let size=0;const bytes=new Uint8Array(cap);
 try {
  for(;;){const {value,done}=await reader.read();if(done)break;if(size+value.length>cap){await reader.cancel();throw new Error('invalid_body');}bytes.set(value,size);size+=value.length;}
 }finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size)));
}
const statusMap=Object.freeze({invalid_request:400,not_authorized:403,slot_not_approved:404,native_workflow_not_authorized:403,
 command_conflict:409,native_result_unconfirmed:202,canonical_readback_failed:202,staging_unconfirmed:202,pipeline_pending:202,
 operation_unconfirmed:202,verified:200,verified_private_no_public_export:200});
export function createScopedRigCommandTransport({trustedCaller,runCommand}={}){
 if(typeof trustedCaller!=='function'||typeof runCommand!=='function')throw new Error('Private Rig command transport is not configured.');
 return async(request, transportIdentity)=>{
  const url=new URL(request.url), params=route.exec(url.pathname);
  if(!params||url.search||request.method!=='POST')return json(404,{error:'not_found'});
  try{if(await trustedCaller(transportIdentity)!==true)return json(404,{error:'not_found'});}catch{return json(404,{error:'not_found'});}
  const session=actorCookie.exec(request.headers.get('Cookie')||'');
  if(!session)return json(401,{error:'sign_in_required'});
  if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type')||''))return json(415,{error:'unsupported_media_type'});
  let body;
  try{body=await readBody(request);}catch{return json(400,{error:'invalid_request'});}
  if(!body||Object.getPrototypeOf(body)!==Object.prototype||Object.keys(body).length!==2||
    !Object.hasOwn(body,'requestId')||!Object.hasOwn(body,'payload')||typeof body.requestId!=='string'||!(/^[A-Za-z0-9_-]{22,80}$/).test(body.requestId)||
    !body.payload||Object.getPrototypeOf(body.payload)!==Object.prototype)return json(400,{error:'invalid_request'});
  try{
   const result=await runCommand({actorSession:session[1],slot:Number(params[1]),point:params[2],requestId:body.requestId,payload:body.payload});
   if(!Object.hasOwn(statusMap,result?.status))return json(502,{error:'unknown_result'});
   // Avoid returning ERP row IDs, raw provider response or exception details across the boundary.
   return json(statusMap[result.status],{status:result.status});
  }catch{return json(502,{error:'unknown_result'});}
 };
}
