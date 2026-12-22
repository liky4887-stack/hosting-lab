import {isScopedRigRoute,scopedRigRoute,scopedRigSlots,actorCookie} from './rig-scoped-panels.mjs';
const root='/api/rig-records';
const production='https://rig.faiad-bergen.workers.dev';
const cookieName='__Host-rig_records';
const ttl=30*60;
const encoder=new TextEncoder();
const slots=Object.freeze(Array.from({length:12},(_,index)=>index+1));
const responseHeaders={
 'Cache-Control':'no-store, private','Content-Type':'application/json; charset=utf-8','Vary':'Cookie',
 'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','Referrer-Policy':'no-referrer',
 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
};
function reply(value,status=200,extra={}){return Response.json(value,{status,headers:{...responseHeaders,...extra}});}
function cookie(value,age){return `${cookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;}
function hex(bytes){return Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');}
function unhex(value){return Uint8Array.from(value.match(/../g),x=>parseInt(x,16));}
function message(...values){return encoder.encode(JSON.stringify(['rig-records-v1',...values]));}
async function keyOf(secret){return crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
async function mac(key,data){return new Uint8Array(await crypto.subtle.sign('HMAC',key,data));}
function configured(env) {
  const p = recordsPass(env);
  const k = recordsKey(env);
  return typeof p === "string" && p.length >= 4 && p.length <= 128 &&
    /^[a-f0-9]{64}$/i.test(k) && Boolean(env.RIG_RECORDS_RATE && env.RIG_RECORDS_RATE.limit);
}
async function authenticated(request,key,password,now){
 const jar=(request.headers.get('Cookie')||'').split(';').map(s=>s.trim());
 const values=jar.filter(s=>s.startsWith(`${cookieName}=`));if(values.length!==1)return false;
 const token=values[0].slice(cookieName.length+1);
 const match=/^(\d{10})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);if(!match)return false;
 const [,expiry,nonce,signature]=match;
 if(+expiry<=now||+expiry>now+ttl)return false;
 return await crypto.subtle.verify('HMAC',key,unhex(signature),message('session',password,expiry,nonce))?+expiry:0;
}
async function input(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||'')||!request.body)return null;
 const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let size=0,text='';
 try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;if(size>1200){await reader.cancel();return null;}text+=decoder.decode(value,{stream:true});}return JSON.parse(text+decoder.decode());}
 catch{return null;}finally{reader.releaseLock();}
}
export async function records(request,env){
 const url=new URL(request.url), path=url.pathname;
 if(url.origin!==production&&!(env.RIG_RECORDS_DEV==='local'&&/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(url.origin)))return reply({error:'records_unavailable'},503);
 if(request.headers.get('Sec-Fetch-Site')==='cross-site')return reply({error:'origin_not_allowed'},403);
 if(env.RIG_APP_CODE_GATE==='1'){
  const detail=isScopedRigRoute(path), read=path===root||detail;
  if(!read&&path!==`${root}/session`&&path!==`${root}/logout`)return reply({error:'not_found'},404);
  if(request.method!==(read?'GET':'POST'))return reply({error:'method_not_allowed'},405,{Allow:read?'GET':'POST'});
  if(!read&&request.headers.get('Origin')!==url.origin)return reply({error:'origin_not_allowed'},403);
  try{return await appCodeRecords(request,env,path,detail);}catch{return reply({error:'records_unavailable'},503,appGateOptions);}
 }
 const detail=/^\/api\/rig-records\/slots\/(?:[1-9]|1[0-2])$/.test(path);
 const read=path===root||detail;
 if(!read&&path!==`${root}/session`&&path!==`${root}/logout`)return reply({error:'not_found'},404);
 if(request.method!==(read?'GET':'POST'))return reply({error:'method_not_allowed'},405,{Allow:read?'GET':'POST'});
 if(!read&&request.headers.get('Origin')!==url.origin)return reply({error:'origin_not_allowed'},403);
 if(path===`${root}/logout`)return reply({ok:true},200,{'Set-Cookie':cookie('',0)});
 if(!configured(env))return reply({error:'records_unavailable'},503);
 const password=recordsPass(env),key=await keyOf(recordsKey(env));
 const now=Math.floor(Date.now()/1000);
 if(read){
  const expiresAt=await authenticated(request,key,password,now);
  if(!expiresAt)return reply({error:'sign_in_required'},401);
  if(detail)return reply({slot:Number(path.split('/').at(-1)),status:'unlinked'});
  return reply({slots,expiresAt});
 }
 // Cloudflare tells the Worker the connecting IP. Do not accept a client-selected key.
 const rate=await env.RIG_RECORDS_RATE.limit({key:`rig-records:${request.headers.get('CF-Connecting-IP')||'unknown'}`});
 if(!rate.success)return reply({error:'try_later'},429,{'Retry-After':'60'});
 const body=await input(request);
 const candidate=typeof body?.password==='string'&&body.password.length<=128?body.password:'';
 const expected=await mac(key,message('password',password));
 if(!await crypto.subtle.verify('HMAC',key,expected,message('password',candidate)))return reply({error:'incorrect_password'},401);
 const expiry=String(now+ttl),nonce=hex(crypto.getRandomValues(new Uint8Array(16)));
 const signature=hex(await mac(key,message('session',password,expiry,nonce)));
 return reply({slots,expiresAt:+expiry},200,{'Set-Cookie':cookie(`${expiry}.${nonce}.${signature}`,ttl)});
}
const appLife=900;
const appGateOptions={'X-Rig-Records-Mode':'personal_code'};
function clearedCookies(){
 const headers=new Headers(responseHeaders);headers.append('Set-Cookie',cookie('',0));
 headers.append('Set-Cookie','__Host-rig_actor=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
 return Response.json({ok:true},{headers});
}
async function appCodeRecords(request,env,path,detail){
 const service=env.RIG_SCOPED_PANELS;
 const appReply=(body,status=200,extra={})=>reply(body,status,{...extra,...appGateOptions});
 if(typeof service?.fetch!=='function')return appReply({error:'records_unavailable'},503);
 const previous=actorCookie(request);
 const relay=(endpoint,headers,body)=>service.fetch(new Request(`https://rig-panels.internal/v1/session/${endpoint}`,{method:'POST',headers,body,redirect:'manual'}));
 if(path===`${root}/logout`){
  if(previous){
   const result=await relay('logout',{Cookie:previous});
   if(!result.ok)return appReply({error:'not_confirmed'},503);
  }
  return clearedCookies();
 }
 if(path===`${root}/session`){
  if(typeof env.RIG_RECORDS_RATE?.limit!=='function')return appReply({error:'records_unavailable'},503);
  if(!(await env.RIG_RECORDS_RATE.limit({key:`rig-personal:${request.headers.get('CF-Connecting-IP')||'unknown'}`})).success)return appReply({error:'try_later'},429);
  const body=await input(request),code=body?.password;
  if(typeof code!=='string'||!/^[A-Za-z0-9]{24}$/.test(code))return appReply({error:'incorrect_password'},401);
  const r=await relay('code',{'Content-Type':'application/json'},JSON.stringify({code}));
  if(r.status===429)return appReply({error:'try_later'},429);
  if(r.status===401)return appReply({error:'incorrect_password'},401);
  // Do not forward relay headers, keys, session JSON or identity metadata to the browser.
  if(!r.ok||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('Content-Type')??''))return appReply({error:'records_unavailable'},503);
  const reader=r.body?.getReader(), data=[];let size=0;
  if(!reader)return appReply({error:'records_unavailable'},503);
  try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>256){await reader.cancel();return appReply({error:'records_unavailable'},503);}data.push(value);}}
  finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const block of data){bytes.set(block,offset);offset+=block.length;}
  const token=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)).opaqueSession;
  if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token))return appReply({error:'records_unavailable'},503);
  // Return an empty body envelope; the browser then loads its roster with the new cookie.
  return appReply({refresh:true},200,{'Set-Cookie':`__Host-rig_actor=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${appLife}`});
 }
 if(!previous)return appReply({error:'sign_in_required'},401);
 if(detail)return scopedRigRoute(request,env,reply);
 const scope=await scopedRigSlots(request,env),now=Math.floor(Date.now()/1000);
 if(scope.individualAccess==='unavailable')return appReply({error:'records_unavailable'},503);
 if(scope.individualAccess!=='verified'||!Number.isSafeInteger(scope.expiresAt)||scope.expiresAt<=now||scope.expiresAt>now+appLife)return appReply({error:'sign_in_required'},401);
 return appReply(scope);
}
const BACKEND = "https://erpnext-mig-qqc.jh.frappe.cloud";
function proxyPath(p) {
  if (p === root || p.startsWith(root + "/")) return false;
  if (p.startsWith("/api/")) return true;
  if (p.startsWith("/files/")) return true;
  if (p.startsWith("/private/files/")) return true;
  return false;
}
async function proxyFetch(request) {
  const u = new URL(request.url);
  const target = new URL(u.pathname + u.search, BACKEND);
  const h = new Headers(request.headers);
  h.set("host", new URL(BACKEND).host);
  h.delete("content-length");
  if (h.has("origin")) h.set("origin", BACKEND);
  const ref = h.get("referer");
  if (ref && ref.startsWith(u.origin)) h.set("referer", BACKEND + ref.slice(u.origin.length));
  let body = null;
  if (!["GET","HEAD"].includes(request.method)) {
    const ab = await request.arrayBuffer();
    if (ab.byteLength > 0) body = ab;
  }
  const resp = await fetch(target, { method: request.method, headers: h, body, redirect: "manual" });
  const out = new Headers(resp.headers);
  const cookies = out.getSetCookie ? out.getSetCookie() : (out.get("set-cookie") ? [out.get("set-cookie")] : []);
  if (cookies.length) {
    out.delete("set-cookie");
    for (const c of cookies) out.append("set-cookie", c.replace(/;\s*Domain=[^;]+/gi, ""));
  }
  const loc = out.get("location");
  if (loc && loc.startsWith(BACKEND)) out.set("location", loc.slice(BACKEND.length) || "/");
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: out });
}
const gateRoot = "/rig-gate";
const gateCookie = "__Host-rig_gate";
const gateTtl = 30 * 24 * 60 * 60;
function normSecret(v, prefix) {
  if (typeof v !== "string") return "";
  let s = v.trim();
  if (prefix && s.toLowerCase().startsWith(prefix.toLowerCase())) s = s.slice(prefix.length).trim();
  return s;
}
function recordsPass(env) {
  const p = env.RIG_RECORDS_PASSWORD || normSecret(env.RIG_GATE_CODE, "CODE=");
  return typeof p === "string" ? p.trim() : "";
}
function recordsKey(env) {
  const k = env.RIG_RECORDS_SESSION_KEY || normSecret(env.RIG_GATE_KEY, "GATE_KEY=");
  return typeof k === "string" ? k.trim() : "";
}
function gateConfigured(env) {
  return typeof normSecret(env.RIG_GATE_CODE, "CODE=") === "string" && normSecret(env.RIG_GATE_CODE, "CODE=").length >= 4 && normSecret(env.RIG_GATE_CODE, "CODE=").length <= 128
    && typeof normSecret(env.RIG_GATE_KEY, "GATE_KEY=") === "string" && /^[a-f0-9]{64}$/i.test(normSecret(env.RIG_GATE_KEY, "GATE_KEY="))
    && typeof normSecret(env.RIG_ERP_API_KEY, "API_KEY=") === "string" && normSecret(env.RIG_ERP_API_KEY, "API_KEY=").length > 0
    && typeof normSecret(env.RIG_ERP_API_SECRET, "API_SECRET=") === "string" && normSecret(env.RIG_ERP_API_SECRET, "API_SECRET=").length > 0;
}
function gateMessage(...values) {
  return encoder.encode(JSON.stringify(["rig-gate-v1", ...values]));
}
async function gateKeyOf(secret) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
async function gateMac(key, data) {
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
}
async function gateAuthenticated(request, env) {
  try {
    const _rp = recordsPass(env);
    const _rk = recordsKey(env);
    if (_rp && /^[a-f0-9]{64}$/i.test(_rk)) {
      const _exp = await authenticated(request, await gateKeyOf(_rk), _rp, Math.floor(Date.now() / 1000));
      if (_exp) return true;
    }
  } catch {}
  const jar = (request.headers.get("Cookie") || "").split(";").map(s => s.trim());
  const values = jar.filter(s => s.startsWith(gateCookie + "="));
  if (values.length !== 1) return false;
  const token = values[0].slice(gateCookie.length + 1);
  const m = /^(\d{10})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
  if (!m) return false;
  const [, expiry, nonce, sig] = m;
  const now = Math.floor(Date.now() / 1000);
  if (+expiry <= now || +expiry > now + gateTtl) return false;
  const key = await gateKeyOf(normSecret(env.RIG_GATE_KEY, "GATE_KEY="));
  return await crypto.subtle.verify("HMAC", key, unhex(sig), gateMessage("session", normSecret(env.RIG_GATE_CODE, "CODE="), expiry, nonce));
}
async function gate(request, env) {
  const path = new URL(request.url).pathname;
  if (request.headers.get("Sec-Fetch-Site") === "cross-site") return reply({ error: "origin_not_allowed" }, 403);
  if (!gateConfigured(env)) return reply({ error: "gate_unavailable" }, 503);
  const now = Math.floor(Date.now() / 1000);
  if (path === gateRoot + "/status" && request.method === "GET") {
    const ok = await gateAuthenticated(request, env);
    return reply({ authenticated: ok });
  }
  if (path === gateRoot + "/login" && request.method === "POST") {
    const body = await input(request);
    const candidate = body && typeof body.code === "string" && body.code.length <= 128 ? body.code : "";
    if (candidate !== normSecret(env.RIG_GATE_CODE, "CODE=")) return reply({ error: "incorrect_code" }, 401);
    const key = await gateKeyOf(normSecret(env.RIG_GATE_KEY, "GATE_KEY="));
    const expiry = String(now + gateTtl);
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    const signature = hex(await gateMac(key, gateMessage("session", normSecret(env.RIG_GATE_CODE, "CODE="), expiry, nonce)));
    return reply({ ok: true, expiresAt: +expiry }, 200, {
      "Set-Cookie": gateCookie + "=" + expiry + "." + nonce + "." + signature + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + gateTtl
    });
  }
  if (path === gateRoot + "/logout" && request.method === "POST") {
    return reply({ ok: true }, 200, {
      "Set-Cookie": gateCookie + "=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"
    });
  }
  return reply({ error: "not_found" }, 404);
}

export default { async fetch(request, env) {
  const path = new URL(request.url).pathname;
  if (path === root || path.startsWith(root + "/")) {
    try { return await records(request, env); } catch { return reply({ error: "records_unavailable" }, 503); }
  }
  if (path === gateRoot + "/debug" && request.method === "GET") {
    const rawCode = env["RIG_GATE_CODE"];
    const rawKey = env["RIG_GATE_KEY"];
    const rawApiKey = env["RIG_ERP_API_KEY"];
    const rawApiSecret = env["RIG_ERP_API_SECRET"];
    const len = (v) => typeof v === "string" ? v.length : -1;
    const normCode = normSecret(rawCode, "CODE=");
    const normKey = normSecret(rawKey, "GATE_KEY=");
    return reply({
      raw: { codeLen: len(rawCode), keyLen: len(rawKey), apiKeyLen: len(rawApiKey), apiSecretLen: len(rawApiSecret) },
      norm: { codeLen: normCode.length, keyLen: normKey.length },
      valid: {
        code: normCode.length >= 4 && normCode.length <= 128,
        key: /^[a-f0-9]{64}$/i.test(normKey),
        apiKey: normSecret(rawApiKey, "API_KEY=").length > 0,
        apiSecret: normSecret(rawApiSecret, "API_SECRET=").length > 0
      },
      configured: gateConfigured(env)
    });
  }
  if (path === gateRoot || path.startsWith(gateRoot + "/")) {
    try { return await gate(request, env); } catch (e) { return reply({ error: "gate_unavailable" }, 503); }
  }
  if (proxyPath(path)) {
    if (!gateConfigured(env)) return reply({ error: "proxy_unavailable" }, 503);
    if (!(await gateAuthenticated(request, env))) return reply({ error: "login_required" }, 401);
    const h = new Headers(request.headers);
    h.set("authorization", "token " + normSecret(env.RIG_ERP_API_KEY, "API_KEY=") + ":" + normSecret(env.RIG_ERP_API_SECRET, "API_SECRET="));
    h.delete("cookie");
    const req2 = new Request(request, { headers: h });
    try { return await proxyFetch(req2); } catch (e) { return new Response("proxy_error: " + String(e && e.message || e), { status: 502 }); }
  }
  return env.ASSETS.fetch(request);
}};
