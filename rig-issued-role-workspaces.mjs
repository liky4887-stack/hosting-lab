import {roleEnvelopes,rigRoleSecretNames} from './rig-role-envelopes.mjs';
// Same scope map as the reviewed role envelopes. Only these already issued IDs
// can use this new, login-only service. 001 and 002 keep their existing paths.
const sections=Object.freeze({
 'safety-director':['incidents','certificates'], 'safety-officer':['incidents','certificates'],
 'mechanical-supervisor':['repairs','maintenance'], 'electrical-supervisor':['repairs','maintenance'],
 'mechanic':['repairs','maintenance'], 'electrician':['repairs','maintenance'],
 'tool-pusher':['reports','handover'], 'night-pusher':['reports','handover'], 'driller':['reports','shift'],
 'rig-storeman':['parts','movements'], 'lahib-central-stores':['parts','movements'],
 'truck-pusher':['vehicles','trips'], 'purchasing-manager':['orders','suppliers'],
 'camp-boss':['camps','requests'], 'rig-camp-supervisor':['camp','requests'],
});
export const issuedLoginRoles = Object.freeze(Object.fromEntries(Object.keys(sections).map(role=>[role,rigRoleSecretNames[role]])));
export function loginOnlyWorkspace(role){
 if(!Object.hasOwn(issuedLoginRoles,role))return null;
 const state=['own','assigned'].includes(roleEnvelopes[role].scope)?'unassigned':'not_connected';
 return sections[role].map(key=>({key,state,rows:[]}));
}
