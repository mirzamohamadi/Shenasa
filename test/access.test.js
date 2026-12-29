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
