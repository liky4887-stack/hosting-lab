// Read-only: this cannot remove anything. Resolve the exact final-test receipt from
// an independently authorized ledger, not a browser request or broad delete response.
const stableKey=v=>typeof v==='string'&&v.length>0&&v.length<=160&&!/[\u0000-\u001f\u007f]/.test(v);
const required=['erp','mariadb','supabase'];
export function createDisposableCleanupEvidenceReader({tenant, getAuthorizedReceipt, readExact}={}){
 if(!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||typeof getAuthorizedReceipt!=='function'||typeof readExact!=='function')throw new Error('Cleanup evidence is not configured.');
 return async receiptId=>{
  if(!stableKey(receiptId))return {status:'scope_unconfirmed',checks:[]};
  let receipt;
  try{receipt=await getAuthorizedReceipt({tenant,receiptId});}catch{return {status:'scope_unconfirmed',checks:[]};}
  const locations=receipt?.locations;
  if(!receipt||receipt.tenant!==tenant||receipt.receiptId!==receiptId||receipt.disposable!==true||receipt.priorTransferVerified!==true||
    !stableKey(receipt.doctype)||!stableKey(receipt.recordId)||typeof receipt.redisUsed!=='boolean'||
    !['projected','withheld_private'].includes(receipt.gitPolicy)||!Array.isArray(locations)||locations.length>20)return {status:'scope_unconfirmed',checks:[]};
  const resources=new Map();
  for(const l of locations){
   if(!l||!['erp','mariadb','supabase','redis','github'].includes(l.kind)||!stableKey(l.resource)||!stableKey(l.exactKey)||
     (l.kind==='github'&&(!stableKey(l.branch)||!l.priorHead||!/^[a-f0-9]{40}$/.test(l.priorHead))))return {status:'scope_unconfirmed',checks:[]};
   const id=JSON.stringify([l.kind,l.resource,l.branch??null]);
   if(resources.has(id))return {status:'scope_unconfirmed',checks:[]};
   resources.set(id,l);
  }
  const kindCount=k=>locations.filter(l=>l.kind===k).length;
  if(!required.every(k=>kindCount(k)===1)||kindCount('redis')!==(receipt.redisUsed?1:0)||
    (receipt.gitPolicy==='projected'?!kindCount('github'):kindCount('github')!==0))return {status:'scope_unconfirmed',checks:[]};
  const checks=[];
  for(const l of resources.values()){
   let state='unconfirmed';
   try{
    const seen=await readExact({tenant,doctype:receipt.doctype,recordId:receipt.recordId,location:l});
    if(seen&&seen.tenant===tenant&&seen.kind===l.kind&&seen.resource===l.resource&&seen.exactKey===l.exactKey&&seen.sourceVerified===true){
     if(seen.state==='present')state='present';
     else if(seen.state==='absent'&& (l.kind!=='github'||(seen.branch===l.branch&&/^[a-f0-9]{40}$/.test(seen.head??'')&&seen.head!==l.priorHead)))state='absent';
    }
   }catch{}
   checks.push({kind:l.kind,state});
  }
  return {status:checks.every(c=>c.state==='absent')?'verified_exact_absence':'cleanup_unconfirmed',checks,
   redis:receipt.redisUsed?'individually_checked':'not_used',github:receipt.gitPolicy==='projected'?'current_heads_only':'withheld_private'};
 };
}
