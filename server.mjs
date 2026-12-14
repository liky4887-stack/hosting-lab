import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const host='127.0.0.1', port=Number(process.env.SITE_PORT||7200);
if(!Number.isInteger(port)||port<1024||port>65535) throw Error('Invalid SITE_PORT');
const html=readFileSync(new URL('./site.html',import.meta.url));
const css=readFileSync(new URL('./site.css',import.meta.url));
const etag='"'+createHash('sha256').update(css).digest('hex')+'"';
createServer((req,res)=>{
  const common={'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer','Cache-Control':'no-store'};
  function send(status,type,body,more={}){
    res.writeHead(status,{...common,'Content-Type':type,...more,...(Buffer.isBuffer(body)?{'Content-Length':body.length}:{})});
    res.end(req.method==='HEAD'?undefined:body);
  }
  if(req.headers.host!==`${host}:${port}`)return send(400,'text/plain; charset=utf-8','Local preview only');
  if(!['GET','HEAD'].includes(req.method))return send(405,'text/plain; charset=utf-8','Method not allowed',{Allow:'GET, HEAD'});
  if(req.url==='/')return send(200,'text/html; charset=utf-8',html);
  if(req.url==='/site.css'){
    const headers={'Cache-Control':'no-cache',ETag:etag};
    if((req.headers['if-none-match']||'').split(',').some(t=>['*',etag,'W/'+etag].includes(t.trim())))return send(304,'text/css; charset=utf-8',undefined,headers);
    return send(200,'text/css; charset=utf-8',css,headers);
  }
  return send(404,'text/plain; charset=utf-8','Not found');
}).listen(port,host,()=>console.log(`Preview: http://${host}:${port}/`));
