'use strict';
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const {randomUUID} = require('node:crypto');
const file = process.env.RBAC_FILE || '/data/access.json';
const origin = process.env.PUBLIC_ORIGIN;
const catalogs = {users:'person', groups:'group', apps:'oauth2', services:'service_account'};
const resources = Object.keys(catalogs);
const fields = {users:'displayname',groups:'description',apps:'displayname',services:'displayname'};
const actions = {reset:'users', email:'users', expiry:'users', members:'groups', policies:'groups',
  editUser:'users',editGroup:'groups',editApp:'apps',editService:'services'};
const edits = {users:'editUser',groups:'editGroup',apps:'editApp',services:'editService'};
const rights = [...resources, ...Object.keys(actions), 'reports','profile','sessions','system','settings','recycle'];
const uuid = value => typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
function validScope(scope) {
  if (scope===undefined) return true;
  return scope && typeof scope==='object' && !Array.isArray(scope) && Object.entries(scope).every(([key,v])=>
    resources.includes(key) && v && ['only','except'].includes(v.mode) &&
    Array.isArray(v.ids) && v.ids.length>0 && v.ids.every(uuid) && new Set(v.ids).size===v.ids.length);
}
// Each action and its scope must be granted by the same rule. Explicit exclusions win.
function permissions(rules) {
  const compile = source=>Object.fromEntries(Object.entries(source || {}).map(([k,v])=>[k,{mode:v.mode,ids:new Set(v.ids)}]));
  const grants = rules.map(r=>({allow:new Set(r.allow),scope:compile(r.scope),write:compile(r.writeScope)}));
  const excludes = (s,id)=>s?.mode==='except' && s.ids.has(id);
  const includes = (s,id)=>s?.mode!=='only' || s.ids.has(id);
  return (key,id,action=key)=>{
    const write=action===edits[key] || action==='reset';
    if (!id || grants.some(g=>excludes(g.scope[key],id) || (write && excludes(g.write[key],id)))) return false;
    return grants.some(g=>g.allow.has(key) && g.allow.has(action) &&
      includes(g.scope[key],id) && (!write || includes(g.write[key],id)));
  };
}
const policyFields=['credential_type_minimum','authsession_expiry','privilege_expiry',
  'auth_password_minimum_length','allow_primary_cred_fallback','limit_search_max_results','limit_search_max_filter_test'];
function project(key, rows, can, people=[]) {
  const identities=new Map();
  for(const p of people) {
    const id=p.attrs.uuid?.[0];
    if(can('users',id)) for(const ref of [id,p.attrs.spn?.[0],p.attrs.name?.[0]]) {
      if(ref) identities.set(ref,p.attrs.name?.[0]);
    }
  }
  return rows.flatMap(({attrs:a})=>{
    const id=a.uuid?.[0];
    if(!can(key,id)) return [];
    const row={uuid:id,name:a.name?.[0],display:a.displayname?.[0]};
    if(key==='users'){
      if(can(key,id,'email')) row.email=a.mail || [];
      if(can(key,id,'expiry')) row.expiry=a.account_expire?.[0] || '';
      if(can(key,id,'reset')) row.recovery=true;
    }
    if(key==='groups'){
      if(can(key,id,'editGroup')) row.description=a.description?.[0] || '';
      if(can(key,id,'members')) row.members=(a.member || []).map(x=>identities.get(x)).filter(Boolean);
      if(can(key,id,'policies') && a.class?.includes('account_policy')) {
        row.policy=Object.fromEntries(policyFields.filter(k=>a[k]?.length).map(k=>[k,a[k][0]]));
      }
    }
    if(can(key,id,edits[key])) row.edit=fields[key];
    return [row];
  });
}
const validGroup = s => typeof s === 'string' && /^[a-z0-9_.-]+@[a-z0-9.-]+$/i.test(s);
function validate(rules) {
  return Array.isArray(rules) && rules.length <= 500 && rules.every(r =>
    r && validGroup(r.group) && typeof r.role === 'string' && r.role.trim() && r.role.length <= 64 &&
    Array.isArray(r.allow) && r.allow.length && r.allow.every(k => rights.includes(k)) &&
    validScope(r.scope) && validScope(r.writeScope) && r.allow.every(k=>!actions[k] || r.allow.includes(actions[k])) &&
    (!r.allow.includes('members') || r.allow.includes('users')) &&
    (!r.allow.some(k=>['reports','recycle'].includes(k)) || r.allow.some(k=>resources.includes(k)))) &&
    new Set(rules.map(r=>r.group)).size === rules.length;
}
function resolve(self, rules, admins) {
  const groups = new Set(self?.youare?.attrs?.memberof || []);
  const matches = rules.filter(r=>groups.has(r.group));
  return {admin:admins.some(g=>groups.has(g)), roles:matches.map(r=>r.role),
    allow:[...new Set(matches.flatMap(r=>r.allow))]};
}
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function upstream(req, path, patch) {
  const headers = {accept:'application/json', host:new URL(origin).host};
  for (const key of ['authorization','cookie']) if (req.headers[key]) headers[key]=req.headers[key];
  if (patch) headers['content-type']='application/json';
  return new Promise((ok, reject)=>{
    const call = https.request({method:patch?'PATCH':'GET',hostname:process.env.IDM_HOST,port:8443,servername:new URL(origin).hostname,
      path:'/v1/'+path,headers,timeout:12000}, res=>{
      let data='';
      res.setEncoding('utf8');
      res.on('data', chunk=>{data+=chunk;});
      res.on('error',reject);
      res.on('end',()=>{
        if (patch && [200,204].includes(res.statusCode)) return ok({});
        if (res.statusCode!==200) return reject(Object.assign(new Error('Kanidm denied or failed the request'),{status:res.statusCode===401?401:403}));
        try { ok(JSON.parse(data)); } catch(e) { reject(e); }
      });
    });
    call.on('timeout',()=>call.destroy(new Error('Timeout')));
    call.on('error',reject);
    call.end(patch ? JSON.stringify(patch) : undefined);
  });
}
function createServer({admins, file, origin, upstream}) {
  if (!admins.every(validGroup) || !origin.startsWith('https://')) throw Error('Invalid settings');
  let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {version:'0',rules:[]};
  if (!validate(state.rules)) throw Error('Invalid policy file');
  async function handle(req) {
    const path = req.url.split('?')[0];
    const self = await upstream(req,'self');
    const snapshot=state;
    const access = resolve(self,snapshot.rules,admins);
    const memberships = new Set(self?.youare?.attrs?.memberof || []);
    const can = permissions(snapshot.rules.filter(r=>memberships.has(r.group)));
    const has = key=>access.allow.includes(key);
    const visible = async key=>{
      const rows=await upstream(req,catalogs[key]);
      const people=key==='groups' && has('members') ? await upstream(req,'person') : [];
      return project(key,rows,can,people);
    };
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
        const next={version:randomUUID(),rules:input.rules.map(({group,role,allow,scope,writeScope})=>({group,role,allow,scope,writeScope}))};
        fs.writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600});
        fs.renameSync(file+'.tmp',file);
        state=next;
        console.info('RBAC updated',self.youare.attrs.uuid?.[0],state.version);
        return state;
      }
      if(snapshot!==state) fail(409,'Permissions changed. Reload.');
      if (path==='/v1/shenasa/reset' && uuid(input?.uuid) && can('users',input.uuid,'reset')) {
        return upstream(req,'person/'+input.uuid+'/_credential/_update_intent/900');
      }
      if(path==='/v1/shenasa/edit' && resources.includes(input?.key) && uuid(input.uuid) &&
          can(input.key,input.uuid,edits[input.key])) {
        if(typeof input.value!=='string' || !input.value.trim() || input.value.length>256) fail(400,'Enter a value up to 256 characters.');
        return upstream(req,catalogs[input.key]+'/'+input.uuid,{attrs:{[fields[input.key]]:[input.value.trim()]}});
      }
    }
    const key=path.split('/').pop();
    if(req.method==='GET' && path==='/v1/shenasa/'+key && has(key)) {
      if(resources.includes(key)) return visible(key);
      if(key==='policies') return (await visible('groups')).filter(r=>r.policy).map(({name,policy})=>({name,policy}));
      if(key==='reports') return Promise.all(resources.filter(has).map(async k=>{
        const entries=await upstream(req,catalogs[k]);
        return {name:k,display:String(entries.filter(e=>can(k,e.attrs.uuid?.[0],'reports')).length)};
      }));
      if(key==='recycle') {
        const types={person:'users',group:'groups',service_account:'services',oauth2_resource_server:'apps'};
        return (await upstream(req,'recycle_bin')).flatMap(({attrs:a})=>{
          const type=Object.keys(types).find(k=>a.class?.includes(k));
          return type && can(types[type],a.uuid?.[0],'recycle') ? [{name:a.name?.[0],display:types[type]}] : [];
        });
      }
      if(key==='profile') return [{name:self.youare.attrs.name?.[0],display:self.youare.attrs.displayname?.[0]}];
      if(key==='settings') return [{name:'Shenasa origin',display:origin}];
      if(key==='sessions') {
        const session=await upstream(req,'self/_uat');
        return [{name:'Current session expiry',display:session.expiry || 'No expiry returned'}];
      }
      if(key==='system') {
        const domain=(await upstream(req,'domain')).attrs;
        return [{name:domain.domain_name?.[0] || 'Domain',display:domain.domain_display_name?.[0]}];
      }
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
