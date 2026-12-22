// Unmounted private transport. The identity of the calling service must come from
// actual hosting infrastructure (service binding, authenticated private ingress).
// Do not implement `authenticateCaller` by trusting a forwarded request header.
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store, private','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});
const denied=()=>json({error:'not_authorized'},401);
const session=/^__Host-rig_actor=([A-Za-z0-9_-]{43})$/;
async function bodyOf(r){
 if(!/^application\/json(?:\s*;|$)/i.test(r.headers.get('Content-Type')??'')||!r.body)return null;
 const reader=r.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});let length=0,text='';
 try{for(;;){const{done,value}=await reader.read();if(done)break;length+=value.length;if(length>192){await reader.cancel();return null;}text+=decoder.decode(value,{stream:true});}return JSON.parse(text+decoder.decode());}
 catch{return null;}finally{reader.releaseLock();}
}
export function createRigAppCodePrivateTransport({service,authenticateCaller}={}){
 if(!service||![service.login,service.logout,service.read,authenticateCaller].every(x=>typeof x==='function'))throw new Error('Private Rig transport is not configured.');
 return async request=>{
  const url=new URL(request.url);
  if(url.search)return json({error:'not_found'},404);
  try {
   const trusted=await authenticateCaller(request);
   if(trusted?.allowed!==true)return denied();
   if(request.method==='GET'&&url.pathname.startsWith('/v1/slots'))return service.read(request);
   if(request.method!=='POST')return json({error:'not_found'},404);
   if(url.pathname==='/v1/session/logout'){
    const match=session.exec(request.headers.get('Cookie')??'');
    if(!match)return denied();
    // The adapter must return true when deletion or prior absence was verified.
    return await service.logout(match[1])?json({ok:true}):json({error:'unavailable'},503);
   }
   if(url.pathname!=='/v1/session/code')return json({error:'not_found'},404);
   const b=await bodyOf(request);
   if(!b||Object.getPrototypeOf(b)!==Object.prototype||Object.keys(b).length!==1||!Object.hasOwn(b,'code'))return denied();
   const result=await service.login({code:b.code,trustedSource:trusted.source});
   if(result.status==='try_later')return json({error:'try_later'},429);
   if(result.status!=='verified'||!(/^[A-Za-z0-9_-]{43}$/.test(result.opaqueSession??'')))return denied();
   return json({opaqueSession:result.opaqueSession});
  }catch{return json({error:'unavailable'},503);}
 };
}
