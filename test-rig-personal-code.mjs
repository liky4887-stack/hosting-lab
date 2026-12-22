import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRigPersonalCodeGate,buildRigPersonalCodeVerifier} from './rig-personal-code.mjs';
const tenant='rig-fixture', a='a'.repeat(40),b='b'.repeat(40),aNew='c'.repeat(40);
const codes={alpha:'FixtureAlphaCode12345678',bravo:'FixtureBravoCode12345678',updated:'UpdatedAlphaCode12345678'};
test('personal code authenticates only its verified individual session; expiry, individual rotation and revocation are enforced',async()=>{
 const actor=x=>({tenant,identity:x});const sessions=new Map([[a,actor('alpha')],[b,actor('bravo')],[aNew,actor('alpha')]]);
 const verifier=new Map(),stamps=new Map();let allow=true;let now=1000;let attempts=0;
 for(const identity of ['alpha','bravo'])verifier.set(identity,await buildRigPersonalCodeVerifier({tenant,identity,code:codes[identity]}));
 for(const [id,row] of verifier){assert.equal(row.digest.length,64);assert.equal(row.salt.length,32);assert(!JSON.stringify(row).includes(codes[id]));}
 const gate=createRigPersonalCodeGate({tenant,now:()=>now,verifyActor:opaque=>sessions.get(opaque),
  takeAttempt:({identity})=>{assert(verifier.has(identity));attempts++;return allow;},
  readCodeVerifier:({identity})=>verifier.get(identity),readVerification:({opaqueSession})=>stamps.get(opaqueSession),
  commitVerification:row=>{if(verifier.get(row.identity)?.revision!==row.revision)return false;stamps.set(row.opaqueSession,row);return true;}});
 assert.equal((await gate.check({opaqueSession:'not-a-session',code:codes.alpha})).status,'not_authorized');assert.equal(attempts,0);
 assert.equal(await gate.requireVerifiedActor(a),null);
 assert.equal((await gate.check({opaqueSession:a,code:codes.bravo})).status,'not_authorized');assert.equal(stamps.size,0);
 allow=false;assert.equal((await gate.check({opaqueSession:a,code:codes.alpha})).status,'try_later');allow=true;
 assert.equal((await gate.check({opaqueSession:a,code:codes.alpha})).status,'verified');
 assert.equal((await gate.check({opaqueSession:b,code:codes.bravo})).status,'verified');
 assert.equal((await gate.requireVerifiedActor(a)).identity,'alpha');assert.equal(await gate.requireVerifiedActor(aNew),null);
 verifier.set('alpha',await buildRigPersonalCodeVerifier({tenant,identity:'alpha',code:codes.updated}));
 assert.equal(await gate.requireVerifiedActor(a),null);assert.equal((await gate.requireVerifiedActor(b)).identity,'bravo');
 assert.equal((await gate.check({opaqueSession:a,code:codes.alpha})).status,'not_authorized');
 assert.equal((await gate.check({opaqueSession:a,code:codes.updated})).status,'verified');
 sessions.delete(a);assert.equal(await gate.requireVerifiedActor(a),null);
 now+=900001;assert.equal(await gate.requireVerifiedActor(b),null);
});
