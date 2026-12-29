'use strict';
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const {randomUUID} = require('node:crypto');
const file = process.env.RBAC_FILE || '/data/access.json';
const origin = process.env.PUBLIC_ORIGIN;
const catalogs = {users:'person', groups:'group', apps:'oauth2', services:'service_account'};
const rights = [...Object.keys(catalogs), 'reset'];
const validGroup = s => typeof s === 'string' && /^[a-z0-9_.-]+@[a-z0-9.-]+$/i.test(s);
function validate(rules) {
  return Array.isArray(rules) && rules.length <= 500 && rules.every(r =>
    r && validGroup(r.group) && typeof r.role === 'string' && r.role.trim() && r.role.length <= 64 &&
    Array.isArray(r.allow) && r.allow.length && r.allow.every(k => rights.includes(k)) &&
    (!r.allow.includes('reset') || r.allow.includes('users'))) &&
    new Set(rules.map(r=>r.group)).size === rules.length;
}
function resolve(self, rules, admins) {
  const groups = new Set(self?.youare?.attrs?.memberof || []);
  const matches = rules.filter(r=>groups.has(r.group));
  return {admin:admins.some(g=>groups.has(g)), roles:matches.map(r=>r.role),
    allow:[...new Set(matches.flatMap(r=>r.allow))]};
}
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function upstream(req, path) {
  const headers = {accept:'application/json', host:new URL(origin).host};
  for (const key of ['authorization','cookie']) if (req.headers[key]) headers[key]=req.headers[key];
  return new Promise((ok, reject)=>{
    const call = https.get({hostname:process.env.IDM_HOST,port:8443,servername:new URL(origin).hostname,
      path:'/v1/'+path,headers,timeout:12000}, res=>{
      let data='';
      res.setEncoding('utf8');
      res.on('data', chunk=>{data+=chunk;});
      res.on('error',reject);
      res.on('end',()=>{
        if (res.statusCode!==200) return reject(Object.assign(new Error('Kanidm denied or failed the request'),{status:res.statusCode===401?401:403}));
        try { ok(JSON.parse(data)); } catch(e) { reject(e); }
      });
    });
    call.on('timeout',()=>call.destroy(new Error('Timeout')));
    call.on('error',reject);
  });
}
function createServer({admins, file, origin, upstream}) {
  if (!admins.every(validGroup) || !origin.startsWith('https://')) throw Error('Invalid settings');
  let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {version:'0',rules:[]};
  if (!validate(state.rules)) throw Error('Invalid policy file');
  async function handle(req) {
    const path = req.url.split('?')[0];
    const self = await upstream(req,'self');
    const access = resolve(self,state.rules,admins);
    if (path==='/check' && access.admin) return {};
    if (path==='/v1/shenasa/me' && req.method==='GET') return access;
    if (path==='/v1/shenasa/rules' && access.admin && req.method==='GET') return {...state,admins};
    if (req.method==='POST') {
      if (req.headers.origin!==origin || req.headers['content-type']!=='application/json') fail(403,'Invalid origin or content type');
      let raw='';
      req.setEncoding('utf8');
      for await (const chunk of req) { raw+=chunk; if(raw.length>131072) fail(413,'Request too large'); }
      let input;
      try {input=JSON.parse(raw);} catch {fail(400,'Invalid JSON');}
      if (path==='/v1/shenasa/rules' && access.admin) {
        if (input?.version!==state.version) fail(409,'Rules changed. Reload before saving.');
        if (!validate(input.rules) || input.rules.some(r=>admins.includes(r.group))) fail(400,'Invalid or duplicate group or permission');
        const next={version:randomUUID(),rules:input.rules.map(({group,role,allow})=>({group,role,allow}))};
        fs.writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600});
        fs.renameSync(file+'.tmp',file);
        state=next;
        console.info('RBAC updated',self.youare.attrs.uuid?.[0],state.version);
        return state;
      }
      if (path==='/v1/shenasa/reset' && access.allow.includes('reset') && typeof input?.uuid==='string' && /^[a-f0-9-]{36}$/i.test(input.uuid)) {
        return upstream(req,'person/'+input.uuid+'/_credential/_update_intent/900');
      }
    }
    const key=path.split('/').pop();
    if(req.method==='GET' && path==='/v1/shenasa/'+key && Object.hasOwn(catalogs,key) && access.allow.includes(key)) {
      const rows=await upstream(req,catalogs[key]);
      return rows.map(({attrs})=>({uuid:attrs.uuid?.[0],name:attrs.name?.[0],display:attrs.displayname?.[0]}));
    }
    fail(403,'Shenasa access denied');
  }
  return http.createServer(async (req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','application/json');
    try {res.end(JSON.stringify(await handle(req)));}
    catch(e){res.statusCode=e.status||503; res.end(JSON.stringify({message:e.status?e.message:'Access service unavailable'}));}
  });
}
if(require.main===module) {
  if (!process.env.IDM_HOST) throw Error('Missing IDM_HOST');
  createServer({admins:process.env.ADMIN_GROUPS.split(','),file,origin,upstream}).listen(8080);
}
module.exports={resolve,validate,createServer};
