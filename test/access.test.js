'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');
const {createServer} = require('../deploy/rbac/server');

test('Role updates persist and take effect on the next directory request', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'shenasa-access-'));
  const file = path.join(dir,'access.json');
  const origin = 'https://test.local';
  let memberof = ['admins@test.local'];
  async function upstream(req, endpoint) {
    if (endpoint === 'self') return {youare:{attrs:{memberof}}};
    assert.equal(endpoint,'person');
    return [{attrs:{uuid:['123'],name:['sam'],mail:['private@test.local']}}];
  }
  async function listen() {
    const server = createServer({admins:['admins@test.local'],file,origin,upstream});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return server;
  }
  let server = await listen();
  t.after(() => {
    server.close();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    fs.rmdirSync(dir);
  });
  const call = (endpoint, data) => fetch('http://127.0.0.1:'+server.address().port+'/v1/shenasa/'+endpoint,{
    method:data?'POST':'GET',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(data)
  });
  const assignment = {version:'0',rules:[{group:'help@test.local',role:'Help Desk',allow:['users']}]};
  const saved = await call('rules',assignment);
  assert.equal(saved.status,200);
  const {version} = await saved.json();
  assert.equal((await call('rules',assignment)).status,409);
  server.close();
  server = await listen();
  memberof = ['help@test.local'];
  assert.deepEqual(await (await call('users')).json(),[{name:'sam',uuid:'123'}]);
  assert.equal((await call('groups')).status,403);
  assert.equal((await call('rules')).status,403);
  memberof = ['admins@test.local'];
  assert.equal((await call('rules',{version,rules:[]})).status,200);
  memberof = ['help@test.local'];
  assert.equal((await call('users')).status,403);
});

test('Per-role scopes restrict fields, actions, related members, reports and recycled items', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shenasa-scope-'));
  const file=path.join(dir,'roles.json');
  const origin='https://test.local';
  const id=n=>'11111111-2222-3333-4444-55555555555'+n;
  const person=n=>({attrs:{uuid:[id(n)],class:['person'],name:['user'+n],spn:['user'+n+'@local'],mail:['user'+n+'@example.com']}});
  const group=n=>({attrs:{uuid:[id(n)],name:['group'+n],class:['group','account_policy'],member:['user1@local','user3@local'],authsession_expiry:['900']}});
  const rules=[
    {role:'Support',group:'help@local',allow:['users','email','editUser','reset','groups','members','policies','reports','recycle'],
      writeScope:{users:{mode:'only',ids:[id(1),id(3)]}},
      scope:{users:{mode:'only',ids:[id(1),id(3),id(6)]},groups:{mode:'except',ids:[id(5)]}}},
    {role:'Directory',group:'read@local',allow:['users','groups'],scope:{users:{mode:'except',ids:[id(3)]}}}
  ];
  fs.writeFileSync(file,JSON.stringify({version:'1',rules}));
  const writes=[];
  const upstream=async(req,path,body)=>{
    if(path==='self') return {youare:{attrs:{memberof:['help@local','read@local']}}};
    if(path==='person') return [person(1),person(2),person(3),person(6)];
    if(path==='group') return [group(4),group(5)];
    if(path==='recycle_bin') return [person(1),person(2),person(3),group(4),group(5)];
    writes.push({path,body});
    return {};
  };
  const server=createServer({admins:['admin@local'],file,origin,upstream});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();fs.unlinkSync(file);fs.rmdirSync(dir);});
  const call=(key,body)=>fetch('http://127.0.0.1:'+server.address().port+'/v1/shenasa/'+key,{
    method:body?'POST':'GET',headers:{origin,'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const get=async k=>(await call(k)).json();
  const users=await get('users');
  assert.deepEqual(users.map(u=>u.name),['user1','user2','user6']);
  assert.deepEqual(users[2].email,['user6@example.com']);
  assert.equal(users[2].edit,undefined);
  assert.equal(users[2].recovery,undefined);
  assert.deepEqual(users[0].email,['user1@example.com']);
  assert.equal(users[0].recovery,true);
  assert.deepEqual(users[1],{name:'user2',uuid:id(2)});
  const groups=await get('groups');
  assert.equal(groups.length,1);
  assert.deepEqual(groups[0].members,['user1']);
  assert.deepEqual(await get('policies'),[{name:'group4',policy:{authsession_expiry:'900'}}]);
  assert.deepEqual(await get('reports'),[{name:'users',display:'2'},{name:'groups',display:'1'}]);
  assert.deepEqual((await get('recycle')).map(r=>r.name),['user1','group4']);
  for(const n of [2,3,6]){
    assert.equal((await call('edit',{key:'users',uuid:id(n),value:'Updated'})).status,403);
    assert.equal((await call('reset',{uuid:id(n)})).status,403);
  }
  assert.equal((await call('edit',{key:'users',uuid:id(1),value:'Updated'})).status,200);
  assert.deepEqual(writes,[{path:'person/'+id(1),body:{attrs:{displayname:['Updated']}}}]);
});
