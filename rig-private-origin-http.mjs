// Optional mount for the owner's backend. The route must also be restricted at
// the host ingress; its key is distinct from the unchanged ERP connector.
import {timingSafeEqual} from 'node:crypto';
const keyOK=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43,128}$/.test(value);
const deny=()=>Response.json({error:'not_found'},{status:404,headers:{'cache-control':'no-store'}});
export function createRigPrivateOriginHandler({broker,key,origin,mark=()=>{}}={}){
 const fixed=new URL(origin);
 if(fixed.protocol!=='https:'||fixed.username||fixed.password||fixed.pathname!=='/'||fixed.search||fixed.hash||!keyOK(key)||typeof broker?.readExact!=='function')throw Error('Private Rig origin is not configured');
 const expected=Buffer.from('Bearer '+key);
 return async request=>{
  const url=new URL(request.url), supplied=request.headers.get('authorization');
  if(url.origin!==fixed.origin||url.pathname!=='/v1/rig-identity'||url.search||request.method!=='POST')return deny();
  if(!supplied||supplied.length!==expected.length||Buffer.byteLength(supplied)!==expected.length||!timingSafeEqual(Buffer.from(supplied),expected)){mark('key_rejected');return deny();}
  mark('key_accepted');
  if(!request.body||!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return deny();
  try{
   const reader=request.body.getReader();const decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
   while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024){await reader.cancel();return deny();}text+=decoder.decode(value,{stream:true});}
   const result=await broker.readExact(JSON.parse(text+decoder.decode()));
   return result?Response.json(result,{headers:{'cache-control':'private, no-store'}}):deny();
  }catch{return deny();}
 };
}
