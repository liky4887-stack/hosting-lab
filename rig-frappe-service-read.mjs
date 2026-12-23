// Approved narrow connector for the app-scoped read handler, not a general ERP proxy.
import {scopedPanelSpecs} from './scoped-rig-panels.mjs';
import {smallFrappeJson,projectExactRigFrappeDocument} from './rig-frappe-actor.mjs';
const word=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{8,240}$/.test(s);
const documentName=s=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&s!=='.'&&s!=='..'&&!/[\\/%\u0000-\u001f\u007f]/.test(s);
export function createRigFrappeServiceReader({tenant,origin,readCredential,request=fetch,mark=()=>{}}={}){
 const site=new URL(origin);
 if(!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||site.protocol!=='https:'||site.username||site.password||site.port||site.pathname!=='/'||site.search||site.hash||
    typeof readCredential!=='function'||typeof request!=='function')throw new Error('Private ERP service reader is not configured.');
 return async ({tenant:bound,actor,point,doctype,name}={})=>{
  const scope=Object.hasOwn(scopedPanelSpecs,point??'')?scopedPanelSpecs[point]:null;
  if(bound!==tenant||actor?.tenant!==tenant||!Array.isArray(actor.points)||!actor.points.includes(point)||!scope||scope.doctype!==doctype||!documentName(name))return null;
  try {
   const c=await readCredential({tenant});
   if(!c)return null;
   if(c.tenant!==tenant||c.erpOrigin!==site.origin||!word(c.apiKey)||!word(c.apiSecret)){mark('erp_credential_invalid');return null;}
   const url=new URL(`/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`,site);
   const response=await request(url,{method:'GET',headers:{Accept:'application/json',Authorization:`token ${c.apiKey}:${c.apiSecret}`},redirect:'error',signal:AbortSignal.timeout(4500)});
   if(!response.ok){
    const status=response.status;
    mark(status===401||status===403?'erp_access_denied':status===404?'erp_not_found':'erp_non_success');
    return null;
   }
   if(response.redirected||!(/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')??''))){mark('erp_response_invalid');return null;}
   const row=projectExactRigFrappeDocument(scope,(await smallFrappeJson(response,262144))?.data,doctype,name);
   mark(row?'completed':'erp_response_invalid');
   return row;
  }catch{mark('erp_request_failed');return null;}
 };
}
