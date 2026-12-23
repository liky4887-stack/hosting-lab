export const nativeWorkspaceViews=Object.freeze({
 'operation-manager':Object.freeze(['tasks','projects']),
 'safety-director':Object.freeze(['incidents','certificates']),
});
export const workspaceRole=v=>typeof v==='string'&&Object.hasOwn(nativeWorkspaceViews,v);
export const workspaceText=(v,n)=>typeof v==='string'&&v.length>0&&v.length<=n&&v.trim()===v&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v);
export const workspaceDate=v=>typeof v==='string'&&/^20\d\d-\d\d-\d\d$/.test(v)&&!Number.isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export function safeNativeWorkspace(data,role){
 if(!workspaceRole(role)||data?.version!==1||data.role!==role||!Array.isArray(data.views)||data.views.length!==2||new Set(data.views.map(v=>v?.key)).size!==2)return null;
 const views=[];
 for(const v of data.views){
  if(!v||!nativeWorkspaceViews[role].includes(v.key)||!['ready','empty','unavailable','not_connected'].includes(v.state)||!Array.isArray(v.rows)||v.rows.length>20||(v.state==='ready')!==(v.rows.length>0))return null;
  const rows=[];
  for(const x of v.rows){
   if(!x||!workspaceText(x.title,140)||!workspaceText(x.detail,140)||(x.date!==undefined&&!workspaceDate(x.date)))return null;
   rows.push({title:x.title,detail:x.detail,...(x.date===undefined?{}:{date:x.date})});
  }
  views.push({key:v.key,state:v.state,rows});
 }
 return {version:1,role,views};
}
