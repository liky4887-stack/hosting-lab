import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers';
import {createIsolatedRigAuthState} from './auth-sqlite.mjs';
import {notFound} from './service-config.mjs';
import {issuedLoginRoles} from '../../rig-issued-role-workspaces.mjs';
const tenantOK=t=>typeof t==='string'&&/^[a-z][a-z0-9-]{1,39}$/.test(t);
export class RigAuthSqliteObject extends DurableObject {
 constructor(ctx,env){super(ctx,env);if(!tenantOK(env.RIG_REGISTRY_TENANT))throw Error('Rig auth storage unavailable');this.state=createIsolatedRigAuthState({tenant:env.RIG_REGISTRY_TENANT,sql:ctx.storage.sql,transaction:op=>ctx.storage.transactionSync(op)});}
 takeDigest(q){return this.state.takeDigest(q);}
 lookup(q){return this.state.lookup(q);}
 create(q){return this.state.create(q);}
 read(q){return this.state.read(q);}
 revoke(q){return this.state.revoke(q);}
 adopt(q){return this.state.adopt(q);}
 disable(q){return this.state.disable(q);}
}
function object(env){
 if(!tenantOK(env.RIG_REGISTRY_TENANT)||typeof env.RIG_AUTH_SQLITE?.getByName!=='function')throw Error('Rig auth storage unavailable');
 return env.RIG_AUTH_SQLITE.getByName(`rig-auth-${env.RIG_REGISTRY_TENANT}`);
}
// Bind only this named entrypoint from the staff receiver. It cannot enroll
// or disable a role. Never bind this Worker to the public tour or add routes.
export class RigAuthRuntime extends WorkerEntrypoint {
 takeDigest(q){return object(this.env).takeDigest(q);}
 lookup(q){return object(this.env).lookup(q);}
 create(q){return object(this.env).create(q);}
 read(q){return object(this.env).read(q);}
 revoke(q){return object(this.env).revoke(q);}
}
// Bind only from the owner-attested provisioner. The provisioner dual-checks
// attested tenant, purpose and operator before invoking these private methods.
export class RigAuthEnrollment extends WorkerEntrypoint {
 adopt(q){return object(this.env).adopt(q);}
 disable(q){return object(this.env).disable(q);}
}
// No general enrollment, rotation or disable method on this fixed-role binding.
export class RigAuthIssued001Enrollment extends WorkerEntrypoint {
 adoptIssued001(q){
  if(q?.tenant!==this.env.RIG_REGISTRY_TENANT||q.record?.tenant!==q.tenant||q.record?.identity!=='operation-manager')return 'conflict';
  return object(this.env).adopt({tenant:q.tenant,record:q.record,operator:'issued-001-first-use'});
 }
}
// Receiver-only first-use adoption for the fixed remaining issued roles; this
// provides no registry read, general enrollment, disable, or credential rotation.
export class RigAuthIssuedRoleEnrollment extends WorkerEntrypoint {
 adoptIssuedRole(q){
  if(q?.tenant!==this.env.RIG_REGISTRY_TENANT||q.record?.tenant!==q.tenant||!Object.hasOwn(issuedLoginRoles,q.record?.identity))return 'conflict';
  return object(this.env).adopt({tenant:q.tenant,record:q.record,operator:'issued-role-first-use'});
 }
}
export default {fetch:notFound};
