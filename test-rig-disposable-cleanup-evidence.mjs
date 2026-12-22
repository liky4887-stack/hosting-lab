import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createDisposableCleanupEvidenceReader} from './rig-disposable-cleanup-evidence.mjs';
const tenant='fixture-tenant',receiptId='approved-fixture-receipt',priorHead='a'.repeat(40);
const location=(kind,suffix,other={})=>({kind,resource:`fixture-${suffix}`,exactKey:`key-${suffix}`,...other});
const providers=[location('erp','erp'),location('mariadb','stage'),location('supabase','shard'),location('redis','cache'),
 location('github','first',{branch:'exports/fixture',priorHead}),location('github','second',{branch:'exports/fixture',priorHead})];
const base={tenant,receiptId,recordId:'disposable-fixture-row',doctype:'Copilot Proposal',disposable:true,priorTransferVerified:true,redisUsed:true,gitPolicy:'projected',locations:providers};
const absent=({location:v})=>({...v,tenant,sourceVerified:true,state:'absent',head:'b'.repeat(40)});
function setup(overrides={}, observation=absent){
 const reads=[];return {reads,inspect:createDisposableCleanupEvidenceReader({tenant,getAuthorizedReceipt:()=>({...base,...overrides}),readExact:async args=>{reads.push(args);return observation(args);}})};
}
test('reads exact prior receipt locations and requires both independently updated GitHub branch heads',async()=>{
 const {reads,inspect}=setup();const result=await inspect(receiptId);assert.equal(result.status,'verified_exact_absence');assert.equal(result.checks.length,6);
 assert.equal(result.github,'current_heads_only');assert.deepEqual(reads.map(r=>r.location),providers);assert(reads.every(r=>r.recordId===base.recordId));
 const stale=setup({},a=>({...absent(a),...(a.location.resource==='fixture-second'?{head:priorHead}:{})}));
 assert.equal((await stale.inspect(receiptId)).status,'cleanup_unconfirmed');
});
test('wrong, missing and duplicated scope is rejected before provider reads',async()=>{
 for(const changes of [{tenant:'different-tenant'},{disposable:false},{priorTransferVerified:false},{locations:providers.slice(1)},
  {locations:[...providers,providers[0]]}]){
  const {reads,inspect}=setup(changes);assert.equal((await inspect(receiptId)).status,'scope_unconfirmed');assert.equal(reads.length,0);
 }
});
test('denied, wrong locator, and still-present rows are not absence; unused stores are not queried',async()=>{
 const failed=setup({},a=>{if(a.location.kind==='erp')throw new Error('denied');return {...absent(a),...(a.location.kind==='mariadb'?{exactKey:'wrong'}:{}),...(a.location.kind==='supabase'?{state:'present'}:{})};});
 assert.deepEqual((await failed.inspect(receiptId)).checks.slice(0,3).map(c=>c.state),['unconfirmed','unconfirmed','present']);
 const privateFlow=setup({locations:providers.slice(0,3),redisUsed:false,gitPolicy:'withheld_private'});
 assert.equal((await privateFlow.inspect(receiptId)).status,'verified_exact_absence');assert.equal(privateFlow.reads.length,3);
});
