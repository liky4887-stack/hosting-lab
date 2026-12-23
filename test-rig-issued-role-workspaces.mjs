import {test} from 'node:test';import assert from 'node:assert/strict';import {createHmac} from 'node:crypto';
import {issuedLoginRoles,loginOnlyWorkspace} from './rig-issued-role-workspaces.mjs';
import {initialIssuedRoleWorkspaces} from './deploy/rig-private-cloudflare/issued-role-first-use.mjs';
const tenant='fixture-company',indexKey=Buffer.alloc(32,9),cfg={tenant,indexKey,manifest:{members:[]},profiles:[]};
const a='FixtureDirector123456789',b='FixtureOfficer1234567890';
const index=value=>createHmac('sha256',indexKey).update(JSON.stringify(['rig-personal',tenant,value])).digest('hex');
const fake=()=>{const calls=[],rows=new Map();return {calls,rows,registry:{readCodeByIndex:async q=>rows.get(q.codeIndex)||null},service:{adoptIssuedRole:async q=>{calls.push(q.record.identity);rows.set(q.record.codeIndex,q.record);return 'applied';}}};};
const env=(fx,options={})=>({RIG_PRIVATE_ISSUED_ROLE_ENROLLMENT:fx.service,RIG_EMPLOYEE_CODE_003:a,RIG_EMPLOYEE_CODE_004:b,...options});
test('all fifteen fixed role IDs have distinct approved labels and never advertise records',()=>{
 assert.deepEqual(Object.values(issuedLoginRoles).map(x=>Number(x.slice(-3))).sort((a,b)=>a-b),Array.from({length:15},(_,i)=>i+3));
 assert.equal(loginOnlyWorkspace('superintendent'),null);assert.equal(loginOnlyWorkspace('operation-manager'),null);
 for(const role of Object.keys(issuedLoginRoles)){const ws=loginOnlyWorkspace(role);assert.equal(ws.length,2);assert.equal(new Set(ws.map(v=>v.key)).size,2);assert(ws.every(v=>['unassigned','not_connected'].includes(v.state)&&v.rows.length===0));}
});
test('default disabled, misspelled scopes, duplicate flags, and code collisions add no access',async()=>{
 const fx=fake(); const get=x=>initialIssuedRoleWorkspaces({cfg,registry:fx.registry,env:env(fx,x)});
 for(const v of [undefined,'002','001,003','003,003','03','003, 004','017,018'])assert.deepEqual(get({RIG_ISSUED_ROLE_FIRST_USE:v}).loginOnlyRoles,[]);
 assert.deepEqual(get({RIG_ISSUED_ROLE_FIRST_USE:'003,004',RIG_EMPLOYEE_CODE_004:a}).loginOnlyRoles,[]);
 assert.deepEqual(get({RIG_ISSUED_ROLE_FIRST_USE:'003,004',RIG_EMPLOYEE_CODE_001:a,RIG_EMPLOYEE_CODE_002:b}).loginOnlyRoles,[]);
 assert.deepEqual(fx.calls,[]);
});
test('first use adopts only the matched enabled role; no role escalation from inconsistent storage',async()=>{
 const fx=fake();const grant=initialIssuedRoleWorkspaces({cfg,registry:fx.registry,env:env(fx,{RIG_ISSUED_ROLE_FIRST_USE:'003'})});
 assert.deepEqual(grant.loginOnlyRoles,['safety-director']);
 assert.equal(await grant.registry.readCodeByIndex({tenant,codeIndex:index(b)}),null);
 assert.equal(await grant.registry.readCodeByIndex({tenant:'wrong-company',codeIndex:index(a)}),null);
 assert.deepEqual(fx.calls,[]);
 fx.rows.set(index(a),{identity:'superintendent'});
 assert.equal(await grant.registry.readCodeByIndex({tenant,codeIndex:index(a)}),null);fx.rows.delete(index(a));
 const results=await Promise.all([1,2,3].map(()=>grant.registry.readCodeByIndex({tenant,codeIndex:index(a)})));
 assert(results.every(r=>r?.identity==='safety-director'));assert.deepEqual(fx.calls,['safety-director']);
 const post=initialIssuedRoleWorkspaces({cfg,registry:fx.registry,env:env(fx)});assert.deepEqual(post.loginOnlyRoles,[]);
});
