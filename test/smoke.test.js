#!/usr/bin/env node
/*
 * smoke.test.js — Shenasa smoke tests (no framework).
 *
 * Full DOM tests run under jsdom when it is installed (npm install).
 * The production app itself is real-only (no mock backend); tests inject a
 * fake API and an authenticated session purely for testing purposes.
 *
 * Without jsdom (e.g. offline installs) the pure-logic tests still run and
 * the DOM suite is reported as SKIPPED, so `npm run check` stays useful.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const JS_FILES = ['config.js', 'i18n.js', 'store.js', 'validation.js', 'qrcode.js',
  'api.js', 'ui.js', 'auth.js', 'pages.js', 'console.js', 'access.js', 'app.js'];

let passed = 0;
let failed = 0;
let skipped = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed++; console.log(`  ok    ${name}`); })
    .catch((err) => {
      failed++;
      failures.push({ name, err });
      console.error(`  FAIL  ${name}\n        ${err && err.message ? err.message : err}`);
    });
}
function skip(name, reason) {
  skipped++;
  console.log(`  skip  ${name} (${reason})`);
}
function assert(cond, msg) { if (!cond) throw new Error('assertion failed: ' + msg); }
function assertEq(a, b, msg) {
  if (a !== b) throw new Error(`assertion failed: ${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}
function assertIncludes(haystack, needle, msg) {
  if (String(haystack).indexOf(needle) < 0) {
    throw new Error(`assertion failed: ${msg} (${JSON.stringify(needle)} not found)`);
  }
}
function assertNotIncludes(haystack, needle, msg) {
  if (String(haystack).indexOf(needle) >= 0) {
    throw new Error(`assertion failed: ${msg} (${JSON.stringify(needle)} unexpectedly present)`);
  }
}
function readFile(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Evaluate the browser scripts inside a minimal window-like context.
function loadModules(extraWindow) {
  const win = Object.assign({
    console,
    setTimeout,
    clearTimeout,
    Promise,
    location: { search: '', hash: '', pathname: '/', href: 'http://localhost/' },
    // Standard window globals real browsers always provide.
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    sessionStorage: memoryStorage(),
    localStorage: memoryStorage(),
    addEventListener() {},
    removeEventListener() {},
    // Minimal document stub: app.js defers boot to DOMContentLoaded, which
    // never fires in this harness, so no DOM is touched during module load.
    document: {
      readyState: 'loading',
      addEventListener() {},
      removeEventListener() {},
      getElementById() { return null; },
      documentElement: { setAttribute() {} }
    }
  }, extraWindow || {});
  const context = vm.createContext(win);
  for (const f of JS_FILES) vm.runInContext(readFile(path.join('js', f)), context, { filename: f });
  return win;
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear()
  };
}

async function main() {
  console.log('smoke tests\n===========');

  // ------------------------------------------------------------------
  // Pure-logic tests (no DOM required)
  // ------------------------------------------------------------------
  const env = loadModules();

  await test('config: defaults present and public (no secrets)', () => {
    assertEq(env.SHENASA_CONFIG.apiUrl, 'https://idm.example.com/v1', 'default apiUrl');
    assertEq(env.SHENASA_CONFIG.oidcClientId, 'shenasa_admin_ui', 'default clientId');
    assert(/^(light|dark|auto)$/.test(env.SHENASA_CONFIG.theme), 'theme enum');
    assertNotIncludes(JSON.stringify(env.SHENASA_CONFIG), 'secret', 'no secret keys');
    assertNotIncludes(JSON.stringify(env.SHENASA_CONFIG), 'password', 'no passwords');
  });

  await test('config: URL overrides only allowed keys', () => {
    const merged = env.ShenaConfig.resolve({}, '?apiUrl=https://idm.test/v1&theme=dark&evil=%22%3Ebad');
    assertEq(merged.apiUrl, 'https://idm.test/v1', 'apiUrl override');
    assertEq(merged.theme, 'dark', 'theme override');
    assert(!('evil' in merged), 'unknown keys rejected');
    const badTheme = env.ShenaConfig.resolve({}, '?theme=gothic');
    assertEq(badTheme.theme, 'light', 'invalid theme rejected');
  });

  await test('config: OAuth base strips trailing /v1 (origin root)', () => {
    assertEq(env.ShenaConfig.oauthBaseOf('https://idm.test/v1'), 'https://idm.test', 'strip /v1');
    assertEq(env.ShenaConfig.oauthBaseOf('https://idm.test/v1/'), 'https://idm.test', 'strip /v1/');
    assertEq(env.ShenaConfig.oauthBaseOf('https://idm.test'), 'https://idm.test', 'leave bare origin');
  });

  await test('config: ?apiUrl= query override restricted to the same registrable domain', () => {
    // The query override is unauthenticated: a crafted link must not be able
    // to point the client (and the SSO sign-in) at an attacker's server.
    // Cross-domain non-loopback SPA origins get the override DROPPED.
    const w = loadModules({
      location: { origin: 'https://shenasa.example.com', search: '', hash: '', pathname: '/', href: 'https://shenasa.example.com/' }
    });
    const cross = w.ShenaConfig.resolve({}, '?apiUrl=https://attacker.test/v1');
    assertEq(cross.apiUrl, 'https://idm.example.com/v1', 'cross-domain override dropped, default wins');
    const same = w.ShenaConfig.resolve({}, '?apiUrl=https://idm.example.com/v1');
    assertEq(same.apiUrl, 'https://idm.example.com/v1', 'same registrable domain kept');
    const sub = w.ShenaConfig.resolve({}, '?apiUrl=https://idm.eu.example.com/v1');
    assertEq(sub.apiUrl, 'https://idm.eu.example.com/v1', 'same registrable domain (different label) kept');

    // Loopback SPA origin (dev quick start): any https override is allowed.
    const dev = loadModules({
      location: { origin: 'http://localhost:8080', search: '', hash: '', pathname: '/', href: 'http://localhost:8080/' }
    });
    const quick = dev.ShenaConfig.resolve({}, '?apiUrl=https://idm.example.com/v1');
    assertEq(quick.apiUrl, 'https://idm.example.com/v1', 'loopback dev override accepted');
    const devRemote = dev.ShenaConfig.resolve({}, '?apiUrl=https://idm.other.test/v1');
    assertEq(devRemote.apiUrl, 'https://idm.other.test/v1', 'loopback accepts any https override');

    // A non-loopback origin may still never override to plain http.
    const prod = loadModules({
      location: { origin: 'https://shenasa.example.com', search: '', hash: '', pathname: '/', href: 'https://shenasa.example.com/' }
    });
    const plainHttp = prod.ShenaConfig.resolve({}, '?apiUrl=http://idm.example.com/v1');
    assertEq(plainHttp.apiUrl, 'https://idm.example.com/v1', 'plain http override dropped (unsafe scheme)');
  });

  await test('api: in-flight GET dedup is keyed on the session epoch', async () => {
    // Identical GETs from DIFFERENT sessions must never share an in-flight
    // promise — a sign-out/sign-in mid-flight would otherwise hand the new
    // session the previous session's response.
    let calls = 0;
    const w = loadModules({
      location: { origin: 'https://idm.example.test', search: '', hash: '', pathname: '/admin/', href: 'https://idm.example.test/admin/' },
      fetch: async () => { calls++; return { ok: true, status: 200, text: async () => '{}' }; }
    });
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    const p1 = w.Api._request('GET', '/v1/example');
    const p2 = w.Api._request('GET', '/v1/example');
    assert(p1 === p2, 'same-session identical GETs share the in-flight promise');
    await Promise.all([p1, p2]);
    assertEq(calls, 1, 'only one network request for the dedup pair');
    w.Store.setUser({ name: 'alice', token: '', roles: [], authMethod: 'sso' }); // bumps sessionEpoch
    const p3 = w.Api._request('GET', '/v1/example');
    assert(p3 !== p1, 'a new session epoch issues a fresh request');
    await p3;
    assertEq(calls, 2, 'second request really went to the network');
  });

  await test('reports: parseCsv handles a BOM and quoted fields', () => {
    // Excel's "CSV UTF-8" writes a BOM: without stripping it the header row
    // is not detected and imports treat the header as data.
    const withBom = '\uFEFFname,displayname\nalice,Alice\n';
    const rows = env.ShenaReports.parseCsv(withBom);
    assertEq(rows.length, 2, 'BOM stripped, header detected');
    assertEq(rows[0][0], 'name', 'header cell has no BOM prefix');
    const quoted = 'name,displayname\n"doe, john","Say ""hi"""\n';
    const rows2 = env.ShenaReports.parseCsv(quoted);
    assertEq(rows2[1][0], 'doe, john', 'quoted commas parsed');
    assertEq(rows2[1][1], 'Say "hi"', 'escaped quotes parsed');
  });

  await test('ui: fieldHtml binds <label for> with an inline generated id', () => {
    const html = env.Ui.fieldHtml({ name: 'displayname', label: 'Display name', value: 'x' });
    assertIncludes(html, 'id="f-displayname"', 'generated input carries id="f-<name>"');
    assertIncludes(html, 'for="f-displayname"', 'label for= points at the id');
    // The custom-input path must still get a bound label (caller carries the id).
    const custom = env.Ui.fieldHtml({ name: 'custom', label: 'Custom', input: '<input class="input" id="f-custom"/>' });
    assertIncludes(custom, 'for="f-custom"', 'custom input keeps its label association');
  });

  await test('validation: create-user rules', () => {
    const bad = env.Validation.personForm({ name: 'BAD NAME!', displayname: '', mail: 'not-an-email', validFrom: 'nope' });
    assert(!bad.ok, 'invalid form rejected');
    assert(bad.errors.name, 'username error reported');
    assert(bad.errors.displayname, 'displayname error reported');
    assert(bad.errors.mail, 'email error reported');
    assert(bad.errors.validFrom, 'date error reported');
    const good = env.Validation.personForm({
      name: 'alice_d-1', displayname: 'Alice', mail: 'alice@example.test', validFrom: '2026-01-01', expire: '2027-01-01'
    });
    assert(good.ok, 'valid form accepted: ' + JSON.stringify(good.errors));
    assert(env.Validation.inviteDays('7').ok, 'valid day count accepted');
    assert(!env.Validation.inviteDays('900').ok, 'days out of range rejected');
    assert(!('inviteForm' in env.Validation), 'invitation form removed (Kanidm has no invitations API)');
  });

  await test('validation: usernames follow the server INAME_RE — dots allowed', () => {
    // Server rule (v1.10.5 value.rs): ^[a-z][a-z0-9-_\.]{0,63}$ + reserved
    // names {"root","dn=token"} — a previous client regex wrongly banned dots.
    assert(env.Validation.username('m.mirzamohammadi').ok, 'dotted username accepted (firstname.lastname)');
    assert(env.Validation.username('alice.smith_1-x').ok, 'mixed separators accepted');
    assert(env.Validation.username('a').ok, 'single letter accepted');
    assert(!env.Validation.username('1alice').ok, 'must start with a letter');
    assert(!env.Validation.username('-alice').ok, 'leading hyphen rejected');
    assert(!env.Validation.username('.alice').ok, 'leading dot rejected');
    assert(!env.Validation.username('_alice').ok, 'leading underscore rejected');
    assert(!env.Validation.username('Alice').ok, 'uppercase rejected (server lowercases)');
    assert(!env.Validation.username('root').ok, 'reserved name rejected');
    assert(!env.Validation.username('m.m ir').ok, 'spaces rejected');
    const g = env.Validation.groupForm({ name: 'team.one', description: 'ok' });
    assert(g.ok, 'dotted group name accepted');
    const tooLong = env.Validation.groupForm({ name: 'team', description: 'x'.repeat(300) });
    assert(!tooLong.ok && tooLong.errors.description, 'description length capped');
  });

  await test('RBAC: role mapping and gating helpers', () => {
    const roles = env.Store.rolesFromGroups(['idm_admins@idm.example.test', 'staff@idm.example.test']);
    assert(roles.indexOf('idm_admins') >= 0, 'SPN domain stripped');
    assert(roles.indexOf('staff') >= 0, 'non-role group kept');
    env.Store.user = { roles: ['idm_people_admins'] };
    assert(env.Store.canManagePeople(), 'people admin manages people');
    assert(!env.Store.canManageGroups(), 'people admin cannot manage groups');
    assert(env.Store.canReadPii(), 'people admin reads PII');
    assert(env.Store.canResetAnyPassword(), 'people admin resets passwords');
    env.Store.user = { roles: ['idm_service_desk'] };
    assert(env.Store.canImpersonate(), 'service desk can impersonate');
    assert(!env.Store.canManagePeople(), 'service desk cannot manage people');
    // idm_admins receives NO builtin people ACPs (dl14/access.rs): it can
    // change MEMBERSHIP of the built-in idm_* role groups only.
    env.Store.user = { roles: ['idm_admins'] };
    assert(!env.Store.canManagePeople(), 'idm_admins cannot manage persons (needs idm_people_admins)');
    assert(!env.Store.canManageGroups(), 'idm_admins cannot create/edit ordinary groups');
    assert(env.Store.canEditGroupMembers(), 'idm_admins edits members of the role groups it entry-manages');
    assert(!env.Store.canRecycleBin(), 'idm_admins cannot see the recycle bin');
    env.Store.user = { roles: ['idm_recycle_bin_admins'] };
    assert(env.Store.canRecycleBin(), 'recycle bin role grants recycle bin');
    env.Store.user = { roles: [] };
    assert(!env.Store.canManagePeople(), 'no roles: nothing allowed');
    assert(!env.Store.canSelfEditMail(), 'no roles: no self mail edit');
    env.Store.user = null;
  });

  await test('XSS: esc() neutralises markup', () => {
    const out = env.Ui.esc('<img src=x onerror=alert(1)>"');
    assertNotIncludes(out, '<img', 'no live tag survives esc()');
    assertIncludes(out, '&lt;img', 'angle brackets escaped');
    assertIncludes(out, '&quot;', 'quotes escaped');
  });

  await test('QR: square matrix within v1-10 and SVG output', () => {
    const m = env.QRCode.toModules('HELLO WORLD', 'L');
    assertEq(m.length, 21, 'v1 size 21');
    for (const row of m) assertEq(row.length, 21, 'square matrix');
    const big = env.QRCode.toModules('https://idm.example.test/ui/reset?token=' + 'ab'.repeat(60), 'M');
    assert(big.length >= 41, 'larger version selected for longer data');
    const svg = env.QRCode.toSVG('HELLO WORLD', { ecl: 'M', moduleSize: 5 });
    assertIncludes(svg, '<svg', 'SVG root');
    assertIncludes(svg, '<path', 'modules path');
    let threw = false;
    try { env.QRCode.toModules('x'.repeat(500), 'L'); } catch (e) { threw = true; }
    assert(threw, 'oversize data throws');
  });

  await test('SSO: authorise URL on origin root with PKCE S256', () => {
    const url = env.Auth.buildAuthorizeUrl('https://idm.example.test', {
      clientId: 'shenasa_admin_ui',
      redirectUri: 'https://shenasa.example.test/oauth2/redirect',
      scope: 'openid profile email',
      state: 'STATE123',
      nonce: 'NONCE456',
      challenge: 'CHALLENGE789'
    });
    assert(url.startsWith('https://idm.example.test/ui/oauth2?'), 'authorise UI on ORIGIN ROOT');
    assertNotIncludes(url, '/v1/oauth2', 'never under /v1');
    assertNotIncludes(url, '/oauth2/authorize', 'never the American-spelled JSON endpoint');
    assertIncludes(url, 'response_type=code', 'code flow');
    assertIncludes(url, 'code_challenge=CHALLENGE789', 'PKCE challenge');
    assertIncludes(url, 'code_challenge_method=S256', 'PKCE S256');
    assertIncludes(url, 'state=STATE123', 'state');
    assertIncludes(url, 'nonce=NONCE456', 'nonce');
    assertIncludes(url, 'redirect_uri=' + encodeURIComponent('https://shenasa.example.test/oauth2/redirect'), 'redirect uri encoded');
    assertIncludes(url, 'scope=' + encodeURIComponent('openid profile email'), 'scope encoded');
  });

  await test('passkey login: Kanidm stepped /v1/auth flow', async () => {
    const calls = [];
    const fakeAssertion = {
      id: 'cred-id',
      rawId: new Uint8Array([9]).buffer,
      type: 'public-key',
      response: {
        clientDataJSON: new Uint8Array([1]).buffer,
        authenticatorData: new Uint8Array([2]).buffer,
        signature: new Uint8Array([3]).buffer,
        userHandle: null
      }
    };
    const env2 = loadModules({
      isSecureContext: true,
      PublicKeyCredential: function () {},
      navigator: {
        credentials: {
          get: async (opts) => {
            // Realm-agnostic check: buffers created inside the vm sandbox are
            // not instanceof the outer realm's ArrayBuffer.
            assert(opts.publicKey.challenge && typeof opts.publicKey.challenge.byteLength === 'number' &&
              opts.publicKey.challenge.byteLength > 0, 'challenge decoded from base64url to bytes');
            assertEq(opts.publicKey.rpId, 'idm.example.test', 'rpId passed through');
            return fakeAssertion;
          }
        }
      },
      fetch: async (url, init) => {
        calls.push({ url, init });
        const body = init && init.body ? JSON.parse(init.body) : {};
        let payload;
        if (url === 'https://idm.example.test/v1/auth') {
          if (body.step && body.step.init === 'alice') {
            payload = { state: { choose: ['password', 'passkey'] } };
          } else if (body.step && body.step.begin === 'passkey') {
            payload = { state: { 'continue': [{ passkey: { publicKey: { challenge: 'Y2hhbGxlbmdl', rpId: 'idm.example.test', timeout: 60000, userVerification: 'preferred' } } }] } };
          } else if (body.step && body.step.cred && body.step.cred.passkey) {
            assertEq(body.step.cred.passkey.id, 'cred-id', 'assertion id forwarded');
            payload = { state: { success: 'tok-123' } };
          } else {
            throw new Error('unexpected /v1/auth payload ' + JSON.stringify(body));
          }
        } else if (url === 'https://idm.example.test/v1/self') {
          assertEq(init.headers.Authorization, 'Bearer tok-123', '/v1/self called with the fresh token');
          // REAL Kanidm 1.10 shape: WhoamiResponse { youare: Entry }.
          payload = { youare: { attrs: { name: ['alice'], displayname: ['Alice A'], mail: ['alice@example.test'], memberof: ['idm_admins@idm.example.test'] } } };
        } else {
          throw new Error('unexpected url ' + url);
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
      }
    });
    env2.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await env2.Auth.passkeyLogin('alice');
    assertEq(env2.Store.user.name, 'alice', 'user name taken from /v1/self');
    assertEq(env2.Store.user.display_name, 'Alice A', 'display name');
    assertEq(env2.Store.user.token, 'tok-123', 'session token stored');
    assertEq(env2.Store.user.authMethod, 'passkey', 'auth method recorded');
    assert(env2.Store.hasRole('idm_admins'), 'roles derived from whoami youare.memberof');
    assertEq(calls.filter(c => c.url === 'https://idm.example.test/v1/auth').length, 3, 'init + begin + cred steps');

    // Rejections surface clean errors.
    let threw = null;
    try { await env2.Auth.passkeyLogin('  '); } catch (e) { threw = e; }
    assert(threw && /account name/i.test(threw.message), 'empty username rejected locally');

    // An account without passkey gets a clear message (choose lacks "passkey").
    const env3 = loadModules({
      isSecureContext: true,
      PublicKeyCredential: function () {},
      navigator: { credentials: { get: async () => { throw new Error('should not reach the ceremony'); } } },
      fetch: async (url, init) => {
        const body = init && init.body ? JSON.parse(init.body) : {};
        if (body.step && body.step.init === 'bob') {
          return { ok: true, status: 200, text: async () => JSON.stringify({ state: { choose: ['password'] } }) };
        }
        throw new Error('flow must stop after init');
      }
    });
    env3.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    threw = null;
    try { await env3.Auth.passkeyLogin('bob'); } catch (e) { threw = e; }
    assert(threw && /no passkey/i.test(threw.message), 'missing passkey enrolment explained: ' + (threw && threw.message));
  });

  await test('SSO callback: no OAuth2 bearer on /v1, cookie session used', async () => {
    // Kanidm's OIDC access token is client-key signed and invalid on /v1;
    // the web-session cookie from the authorise journey authenticates
    // instead. This test pins that behaviour.
    const b64url = (s) => Buffer.from(s).toString('base64')
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const idToken = b64url('{"alg":"none"}') + '.' + b64url(JSON.stringify({
      sub: 'alice', preferred_username: 'alice', displayname: 'Alice Claims',
      email: 'alice-claims@example.test',
      iss: 'https://idm.example.test/oauth2/openid/shenasa_admin_ui',
      aud: 'shenasa_admin_ui',
      exp: Math.floor(Date.now() / 1000) + 3600,
      groups: ['idm_people_admins@idm.example.test'], nonce: 'N-1'
    })) + '.x';
    const calls = [];
    const env4 = loadModules({
      location: { search: '?code=CODE-1&state=S-1', hash: '', pathname: '/admin/', href: 'https://idm.example.test/admin/' },
      fetch: async (url, init) => {
        calls.push({ url, init });
        if (url === 'https://idm.example.test/oauth2/token') {
          return { ok: true, status: 200, json: async () => ({ access_token: 'OAUTH-AT-MUST-NOT-GO-TO-V1', id_token: idToken }) };
        }
        if (url === 'https://idm.example.test/v1/self') {
          assert(!init.headers.Authorization, 'NO Authorization header sent to /v1 (cookie auth only)');
          // REAL Kanidm 1.10 shape: WhoamiResponse { youare: Entry }.
          return { ok: true, status: 200, text: async () => JSON.stringify({ youare: { attrs: { name: ['alice'], displayname: ['Alice Self'], mail: ['alice@example.test'], memberof: ['idm_admins@idm.example.test'] } } }) };
        }
        throw new Error('unexpected url ' + url);
      }
    });
    env4.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    env4.sessionStorage.setItem('shenasa.pkce', JSON.stringify({ verifier: 'V', state: 'S-1', nonce: 'N-1' }));
    const done = await env4.Auth.handleRedirectCallback('?code=CODE-1&state=S-1');
    assert(done === true, 'callback handled');
    assertEq(env4.Store.user.token, '', 'OIDC access token NOT stored for API use');
    assertEq(env4.Store.user.authMethod, 'sso', 'auth method');
    assertEq(env4.Store.user.name, 'alice', 'identity canonicalised from /v1/self');
    assertEq(env4.Store.user.display_name, 'Alice Self', 'display name from /v1/self (not claims)');
    assert(env4.Store.hasRole('idm_admins'), 'roles from whoami youare.memberof');

    // If the cookie is not usable, the id_token claims are the fallback.
    const env4b = loadModules({
      location: { search: '?code=CODE-1&state=S-1', hash: '', pathname: '/admin/', href: 'https://idm.example.test/admin/' },
      fetch: async (url) => {
        if (url === 'https://idm.example.test/oauth2/token') {
          return { ok: true, status: 200, json: async () => ({ access_token: 'AT', id_token: idToken }) };
        }
        if (url === 'https://idm.example.test/v1/self') {
          return { ok: false, status: 401, text: async () => '' };
        }
        throw new Error('unexpected url ' + url);
      }
    });
    env4b.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    env4b.sessionStorage.setItem('shenasa.pkce', JSON.stringify({ verifier: 'V', state: 'S-1', nonce: 'N-1' }));
    await env4b.Auth.handleRedirectCallback('?code=CODE-1&state=S-1');
    assert(env4b.Store.hasRole('idm_people_admins'), 'claims groups are the fallback when whoami is unreachable');
    assertEq(env4b.Store.user.display_name, 'Alice Claims', 'claims identity fallback');

    // State/nonce protection still enforced.
    env4.sessionStorage.setItem('shenasa.pkce', JSON.stringify({ verifier: 'V', state: 'S-1', nonce: 'N-1' }));
    let threw = null;
    try { await env4.Auth.handleRedirectCallback('?code=CODE-2&state=WRONG'); } catch (e) { threw = e; }
    assert(threw && /state/i.test(threw.message), 'bad state rejected');
  });

  await test('redirect callback: OIDC error responses (?error=) surface to the user', async () => {
    // Kanidm redirects back with ?error=access_denied&error_description=…
    // when the user declines or the request is invalid; this used to be
    // silently ignored (error params left in the address bar, no message).
    const w = loadModules({
      location: { origin: 'https://idm.example.test', search: '', hash: '', pathname: '/admin/', href: 'https://idm.example.test/admin/' }
    });
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    let err = null;
    try { await w.Auth.handleRedirectCallback('?error=access_denied&error_description=User%20declined'); } catch (e) { err = e; }
    assert(err, 'error param throws');
    assert(/access_denied/.test(err.message), 'error code in the message: ' + err.message);
    assertEq(err.oidcError, 'access_denied', 'oidcError property set');
  });

  await test('OIDC claims validation: iss/aud/exp/nonce are all enforced', () => {
    const w = loadModules();
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    const expected = () => ({ issuer: w.Auth.expectedIssuer(), audience: w.ShenaConfig.clientId(), nonce: 'N' });
    const ok = {
      iss: 'https://idm.example.test/oauth2/openid/shenasa_admin_ui',
      aud: 'shenasa_admin_ui',
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: 'N'
    };
    assertEq(w.Auth.validateClaims(ok, expected()), true, 'well-formed claims accepted');
    assertEq(w.Auth.expectedIssuer(), 'https://idm.example.test/oauth2/openid/shenasa_admin_ui', 'issuer derived like discovery');
    const cases = [
      [{ ...ok, iss: 'https://evil.example.test/anything' }, /issuer/i, 'foreign issuer rejected'],
      [{ ...ok, aud: 'some_other_client' }, /aud|client/i, 'foreign audience rejected'],
      [{ ...ok, aud: ['other', 'also_other'] }, /aud|client/i, 'audience list without us rejected'],
      // OIDC Core §3.1.3.7: a multi-audience ID token MUST carry azp naming
      // this client — array-form aud without azp was accepted before v1.3.2.
      [{ ...ok, aud: ['other', 'shenasa_admin_ui'], azp: 'shenasa_admin_ui' }, true, 'multi-aud with matching azp accepted'],
      [{ ...ok, aud: ['other', 'shenasa_admin_ui'] }, /azp/i, 'multi-aud without azp rejected'],
      [{ ...ok, aud: ['other', 'shenasa_admin_ui'], azp: 'other_client' }, /azp/i, 'multi-aud with foreign azp rejected'],
      [{ ...ok, exp: Math.floor(Date.now() / 1000) - 100 }, /expired/i, 'expired token rejected'],
      // 60s clock-skew allowance: 30s-stale still accepted, 61s-stale rejected.
      [{ ...ok, exp: Math.floor(Date.now() / 1000) - 30 }, true, '30s-stale exp accepted (skew window)'],
      [{ ...ok, exp: Math.floor(Date.now() / 1000) - 61 }, /expired/i, '61s-stale exp rejected (outside skew)'],
      [{ ...ok, exp: undefined }, /expired|expiry/i, 'missing expiry rejected'],
      [{ ...ok, nonce: 'OTHER' }, /nonce/i, 'nonce mismatch rejected'],
      [{ ...ok, nonce: undefined }, /nonce/i, 'missing nonce rejected']
    ];
    for (const [claims, re, msg] of cases) {
      let err = null;
      try { w.Auth.validateClaims(claims, expected()); } catch (e) { err = e; }
      if (re === true) assert(!err, msg);
      else assert(err && re.test(err.message), msg + ' (got: ' + (err && err.message) + ')');
    }
    assert(!w.Auth.validateClaims ? false : true, 'validator exists');
    let err = null;
    try { w.Auth.validateClaims(null, expected()); } catch (e) { err = e; }
    assert(err && /no claims/i.test(err.message), 'null claims rejected');
  });

  await test('session restore: tampered storage shapes cannot forge roles', () => {
    const w = loadModules();
    w.sessionStorage.setItem('shenasa.session', JSON.stringify({
      name: 'mallory', token: {}, authMethod: 'sso',
      roles: 'idm_admins' // string, not array — classic shape attack
    }));
    const u = w.Store.restore();
    assert(u, 'session restored');
    assertEq(u.roles.length, 0, 'string roles downgraded to empty array');
    assert(!w.Store.hasRole('idm_admins'), 'forged roles rejected');
    assertEq(u.authMethod, 'sso', 'authMethod kept');
    w.Store.clear();
    w.sessionStorage.setItem('shenasa.session', '{"name":"x","authMethod":"weird","roles":["idm_admins",42]}');
    const u2 = w.Store.restore();
    assertEq(u2.authMethod, 'sso', 'unknown authMethod coerced to sso');
    assertEq(u2.roles.length, 1, 'non-string role entries dropped');
    assert(w.Store.hasRole('idm_admins'), 'legitimate string role kept');
    w.Store.clear();
    w.sessionStorage.setItem('shenasa.session', 'not json{');
    assertEq(w.Store.restore(), null, 'corrupt JSON ignored');
  });

  await test('sign-out: closes the Kanidm server session (GET /ui/logout), not just local state', async () => {
    // Same-origin (single-origin topology): the SPA fetches /ui/logout
    // itself — Kanidm's view_logout_get calls handle_logout AND destroys
    // the auth-session/bearer cookies, so the SSO session really ends.
    const fetches = [];
    const w = loadModules({
      location: { origin: 'https://idm.example.test', search: '', hash: '', pathname: '/admin/', href: 'https://idm.example.test/admin/', assign() { throw new Error('must not navigate on same-origin'); } },
      fetch: async (url, init) => {
        fetches.push({ url, init });
        return { ok: true, status: 200, text: async () => '<html>login</html>' };
      }
    });
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    w.Store.setUser({ name: 'alice', roles: [], token: '', authMethod: 'sso' });
    const res = await w.Auth.signOut();
    assertEq(res.serverLogout, true, 'server session closed');
    assert(!w.Store.user, 'local session cleared');
    assertEq(fetches.length, 1, 'exactly one logout request');
    assertEq(fetches[0].url, 'https://idm.example.test/ui/logout', 'GET /ui/logout on the origin root');
    assertEq(fetches[0].init.credentials, 'include', 'cookie carried so it can be destroyed server-side');

    // Cross-origin (two-domain topology): fetch would be CORS-blocked, so
    // the caller gets a logoutUrl for a top-level navigation instead.
    let navigated = null;
    const w2fetches = [];
    const w2 = loadModules({
      location: { origin: 'https://admin.example.test', search: '', hash: '', pathname: '/', href: 'https://admin.example.test/', assign(u) { navigated = u; } },
      fetch: async (url, init) => { w2fetches.push({ url, init }); return { ok: true, status: 200, text: async () => '' }; }
    });
    w2.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    w2.Store.setUser({ name: 'alice', roles: [], token: '', authMethod: 'sso' });
    const res2 = await w2.Auth.signOut();
    assertEq(res2.serverLogout, false, 'no ajax logout cross-origin');
    assertEq(res2.logoutUrl, 'https://idm.example.test/ui/logout', 'navigation URL handed back');
    assertEq(w2fetches.length, 0, 'no cross-origin fetch attempted');
    assert(!w2.Store.user, 'local session cleared cross-origin too');
  });

  await test('store: write-scope parsing mirrors server AccessScope rules', () => {
    const w = loadModules({});
    // Kanidm 1.10 UatPurpose serialization:
    //   "readonly"                                -> AccessScope::ReadOnly
    //   {"readwrite":{"expiry":null}}             -> ReadOnly (privilege-capable, not stepped-up)
    //   {"readwrite":{"expiry":<epoch secs>}}     -> ReadWrite only while now < expiry
    assertEq(w.Store.parseUatPurpose('readonly'), 0, 'readonly has no write window');
    assertEq(w.Store.parseUatPurpose({ readwrite: { expiry: null } }), 0, 'privilege-capable (expiry None) is NOT writable');
    const future = Math.floor(Date.now() / 1000) + 600; // server default privilege window is 600s
    assertEq(w.Store.parseUatPurpose({ readwrite: { expiry: future } }), future, 'r/w window parsed');
    assertEq(w.Store.parseUatPurpose(undefined), 0, 'missing purpose is read-only');
    w.Store.setWriteExpiry(future);
    assert(w.Store.canWriteNow(), 'writable inside window');
    assert(!w.Store.canWriteNow((future + 1) * 1000), 'read-only after the window closes');
    w.Store.setWriteExpiry(0);
    assert(!w.Store.canWriteNow(), 'no window, no writes');
  });

  await test('store: server version detection + Kanidm compatibility matrix (1.10 & 1.11)', () => {
    const w = loadModules({});
    assertEq(w.Store.serverCompat(), 'unknown', 'no header captured yet -> unknown (never an error)');
    // Supported range — both verified source trees (see README):
    w.Store.setServerVersion('1.10.5');
    assertEq(w.Store.serverCompat(), 'supported', '1.10.x supported');
    w.Store.setServerVersion('1.11.0');
    assertEq(w.Store.serverCompat(), 'supported', '1.11.x supported');
    const p = w.Store.serverVersionParsed();
    assertEq(p.major, 1, 'parsed major'); assertEq(p.minor, 11, 'parsed minor'); assertEq(p.patch, 0, 'parsed patch');
    // Outside the verified range -> unsupported (honest, not a crash):
    w.Store.setServerVersion('1.12.4');
    assertEq(w.Store.serverCompat(), 'supported', '1.12.x supported');
    for (const bad of ['1.9.4', '1.13.0', '1.13.0-dev', '2.0.0', '0.9.9']) {
      w.Store.setServerVersion(bad);
      assertEq(w.Store.serverCompat(), 'unsupported', bad + ' -> unsupported');
    }
    // Whitespace is trimmed; garbage/non-strings are rejected and keep the
    // previous value (a forged header must not flip the badge):
    w.Store.setServerVersion('  1.10.5  ');
    assertEq(w.Store.serverVersion, '1.10.5', 'header value trimmed');
    w.Store.setServerVersion('garbage string with spaces');
    assertEq(w.Store.serverVersion, '1.10.5', 'garbage rejected, previous kept');
    w.Store.setServerVersion('<script>alert(1)</script>');
    assertEq(w.Store.serverVersion, '1.10.5', 'markup rejected');
    w.Store.setServerVersion(123);
    assertEq(w.Store.serverVersion, '1.10.5', 'non-string rejected');
  });

  await test('API client: X-KANIDM-VERSION header feeds the compatibility store', async () => {
    // The server stamps EVERY response (global version middleware in 1.10
    // and 1.11 — server/core/src/https/middleware/mod.rs).
    const w = loadModules({
      fetch: async () => ({
        ok: true, status: 200,
        headers: { get: (h) => (String(h).toLowerCase() === 'x-kanidm-version' ? '1.11.0' : null) },
        text: async () => '[]'
      })
    });
    w.Store.user = { token: 'x' };
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w.Api.listPeople();
    assertEq(w.Store.serverVersion, '1.11.0', 'version captured from response header');
    assertEq(w.Store.serverCompat(), 'supported', 'detected 1.11 is supported');
    // Header absent/stripped (proxy, CORS expose) -> graceful 'unknown':
    const w2 = loadModules({
      fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '[]' })
    });
    w2.Store.user = { token: 'x' };
    w2.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w2.Api.listPeople();
    assertEq(w2.Store.serverCompat(), 'unknown', 'absent header degrades to unknown, no crash');
    // auth.js/api mocks without a headers property at all must not break:
    const w3 = loadModules({
      fetch: async () => ({ ok: true, status: 200, text: async () => '[]' })
    });
    w3.Store.user = { token: 'x' };
    w3.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w3.Api.listPeople();
    assertEq(w3.Store.serverCompat(), 'unknown', 'no headers object tolerated');
  });

  await test('step-up: POST /v1/reauth + passkey swaps in the r/w reissued token', async () => {
    // REAL reauth flow (verified against kanidm v1.10.5 reauth.rs +
    // libs/client reauth_passkey_begin/complete):
    //   POST /v1/reauth  body: "token"     -> {"state":{"continue":[{"passkey":<challenge>}]}}
    //   WebAuthn ceremony
    //   POST /v1/auth    {step:{cred:{passkey:…}}} -> {"state":{"success":"<reissued token>"}}
    // The reissued UAT is ReadWrite{expiry: now+600} — writes pass the
    // AccessScope gate that previously 403'd them.
    const calls = [];
    const fakeAssertion = {
      id: 'cred-id', rawId: new Uint8Array([1]).buffer, type: 'public-key',
      response: {
        clientDataJSON: new Uint8Array([1]).buffer,
        authenticatorData: new Uint8Array([2]).buffer,
        signature: new Uint8Array([3]).buffer,
        userHandle: null
      }
    };
    const w = loadModules({
      isSecureContext: true,
      PublicKeyCredential: function () {},
      navigator: { credentials: { get: async () => fakeAssertion } },
      fetch: async (url, init) => {
        calls.push({ url, init });
        const body = init && init.body ? JSON.parse(init.body) : {};
        let payload = {};
        if (url === 'https://idm.example.test/v1/reauth') {
          assertEq(init.method, 'POST', 'reauth is a POST');
          assertEq(body, 'token', 'AuthIssueSession::Token serializes as bare "token"');
          assertEq(init.headers.Authorization, 'Bearer old-token', 'current session token attached');
          payload = { sessionid: 're-1', state: { 'continue': [{ passkey: { publicKey: { challenge: 'Y2hhbGxlbmdl', rpId: 'idm.example.test', timeout: 60000 } } }] } };
        } else if (url === 'https://idm.example.test/v1/auth') {
          assert(body.step && body.step.cred && body.step.cred.passkey, 'answered with passkey credential');
          payload = { sessionid: 're-1', state: { success: 'rw-token' } };
        } else if (url === 'https://idm.example.test/v1/self/_uat') {
          assertEq(init.headers.Authorization, 'Bearer rw-token', 'scope check uses the NEW token');
          payload = { session_id: 's-1', purpose: { readwrite: { expiry: Math.floor(Date.now() / 1000) + 600 } } };
        } else {
          throw new Error('unexpected url ' + url);
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
      }
    });
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    w.Store.setUser({ name: 'alice', display_name: 'Alice', mail: '', roles: ['idm_people_admins'], token: 'old-token', authMethod: 'passkey' });
    const ok = await w.Auth.stepUp();
    assertEq(ok, true, 'write window is active after step-up');
    assertEq(w.Store.user.token, 'rw-token', 'reissued r/w token swapped in');
    // Roles/identity survive the token swap.
    assert(w.Store.hasRole('idm_people_admins'), 'roles preserved across step-up');
    // A choose-style first answer is handled too (begin passkey first).
    const w2 = loadModules({
      isSecureContext: true,
      PublicKeyCredential: function () {},
      navigator: { credentials: { get: async () => fakeAssertion } },
      fetch: async (url, init) => {
        const body = init && init.body ? JSON.parse(init.body) : {};
        let payload = {};
        if (url === 'https://idm.example.test/v1/reauth') {
          payload = { sessionid: 're-2', state: { choose: ['passkey'] } };
        } else if (url === 'https://idm.example.test/v1/auth' && body.step && body.step.begin === 'passkey') {
          payload = { sessionid: 're-2', state: { 'continue': [{ passkey: { publicKey: { challenge: 'Y2hhbGxlbmdl', rpId: 'x' } } }] } };
        } else if (url === 'https://idm.example.test/v1/auth' && body.step && body.step.cred) {
          payload = { sessionid: 're-2', state: { success: 'rw-token-2' } };
        } else if (url === 'https://idm.example.test/v1/self/_uat') {
          payload = { session_id: 's-2', purpose: { readwrite: { expiry: Math.floor(Date.now() / 1000) + 600 } } };
        } else {
          throw new Error('unexpected ' + url + ' ' + JSON.stringify(body));
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
      }
    });
    w2.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    w2.Store.setUser({ name: 'bob', display_name: 'Bob', mail: '', roles: [], token: 'old-2', authMethod: 'sso' });
    assertEq(await w2.Auth.stepUp(), true, 'choose-then-begin variant also steps up');
    assertEq(w2.Store.user.token, 'rw-token-2', 'token swapped in choose variant');
  });

  await test('403 toast: read-only session points at step-up, not at roles', async () => {
    const toasts = [];
    const w = loadModules({
      document: {
        // readyState 'loading' keeps app.js boot() deferred (never fires).
        readyState: 'loading',
        addEventListener() {},
        createElement: () => ({
          setAttribute() {}, className: '',
          classList: { add() {}, remove() {} },
          set textContent(v) { toasts.push(v); },
          appendChild() {}, addEventListener() {}, style: {},
          parentNode: null, ownerDocument: null
        }),
        querySelector: () => null,
        body: { appendChild() {} }
      }
    });
    w.Store.setUser({ name: 'a', display_name: 'A', mail: '', roles: ['idm_people_admins'], token: 't', authMethod: 'passkey' });
    w.Store.setWriteExpiry(0); // interactive session = read-only
    w.Ui.handleError({ status: 403, message: '' }, 'people');
    assert(toasts.some((m) => /read-only/i.test(m) && /Unlock write access/i.test(m)),
      'read-only session: 403 explains the step-up, got: ' + JSON.stringify(toasts));
    assert(!toasts.some((m) => /idm_people_admins role/i.test(m)),
      'roles hint must NOT fire while the session is the real cause');
    // With an active write window, the original tier explanation applies.
    toasts.length = 0;
    w.Store.setWriteExpiry(Math.floor(Date.now() / 1000) + 600);
    w.Ui.handleError({ status: 403, message: '' }, 'people');
    assert(toasts.some((m) => /idm_people_admins/i.test(m)), 'with r/w window, role tiers are explained again');
  });

  await test('API client: 401 normalisation', async () => {
    const w = loadModules({
      fetch: async () => ({ status: 401, ok: false, text: async () => '{"message":"unauthorized"}', statusText: 'Unauthorized' })
    });
    w.Store.user = { token: 'x' };
    let err = null;
    try { await w.Api.listPeople(); } catch (e) { err = e; }
    assert(err, '401 throws');
    assertEq(err.status, 401, '401 status');
    assertEq(err.message, 'session expired', '401 message');
    assertEq(err.code, '401', '401 code');
    // Features with no Kanidm 1.10 REST surface must NOT exist as stubs —
    // dead "501 not mapped" shims (audit, invitations, other sessions,
    // recycle restore/purge, SCIM import) were removed outright.
    for (const gone of ['listAudit', 'createInvite', 'listInvites', 'revokeInvite',
      'restorePerson', 'restoreGroup', 'purge', 'listSessions', 'revokeSession',
      'revokeAllSessions', 'importScim', 'registerUserPasskey']) {
      assertEq(typeof w.Api[gone], 'undefined', `dead stub ${gone} removed`);
    }
  });

  await test('API client: recycle bin, self UAT and whoami unwrapping (real 1.10 endpoints)', async () => {
    const calls = [];
    const w = loadModules({
      fetch: async (url, init) => {
        calls.push({ url, init });
        let payload = [];
        if (url === 'https://idm.example.test/v1/recycle_bin') payload = [{ attrs: { name: ['old'], uuid: ['u-1'], class: ['person', 'recycled', 'object'] } }];
        if (url === 'https://idm.example.test/v1/recycle_bin/u-1/_revive') payload = {};
        if (url === 'https://idm.example.test/v1/self/_uat') payload = { session_id: 's-1', purpose: 'ReadWrite' };
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
      }
    });
    w.Store.user = { token: 'x' };
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    const recycled = await w.Api.listRecycled();
    assertEq(recycled.length, 1, 'recycled entries listed');
    await w.Api.reviveRecycled('u-1');
    const uat = await w.Api.getSelfUat();
    assertEq(uat.session_id, 's-1', 'UAT returned');
    const urls = calls.map((c) => c.url);
    assertIncludes(urls, 'https://idm.example.test/v1/recycle_bin', 'GET /v1/recycle_bin');
    assertIncludes(urls, 'https://idm.example.test/v1/recycle_bin/u-1/_revive', 'POST _revive by uuid');
    assertIncludes(urls, 'https://idm.example.test/v1/self/_uat', 'GET /v1/self/_uat');
    const revive = calls.find((c) => c.url.indexOf('_revive') >= 0);
    assertEq(revive.init.method, 'POST', 'revive is a POST');
    assertEq(revive.init.body, undefined, 'revive has no body');
    // whoami WhoamiResponse { youare: Entry } unwrapping + bare tolerance.
    const wrapped = { youare: { attrs: { name: ['alice'] } } };
    assertEq(w.Api.selfEntry(wrapped).attrs.name[0], 'alice', 'youare unwrapped');
    const bare = { attrs: { name: ['bob'] } };
    assertEq(w.Api.selfEntry(bare).attrs.name[0], 'bob', 'bare entry tolerated');
  });

  await test('API client: OAuth2 / service-account / domain wiring (verified 1.10+1.11 contracts)', async () => {
    const calls = [];
    const w = loadModules({
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, body: init.body });
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' };
      }
    });
    w.Store.user = { token: 'x' };
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w.Api.listOauth2Clients();
    await w.Api.getOauth2Client('next cloud');
    await w.Api.createOauth2PublicClient({ name: 'nc', displayname: 'NC', originLanding: 'https://c.example.test/cb' });
    await w.Api.createOauth2BasicClient({ name: 'api', displayname: 'API', originLanding: 'https://a.example.test/' });
    await w.Api.updateOauth2Client('nc', { displayname: 'NC2', oauth2_rs_origin: ['https://c.example.test/cb'] });
    await w.Api.deleteOauth2Client('nc');
    await w.Api.getOauth2BasicSecret('api');
    await w.Api.setOauth2ScopeMap('wiki', 'it team', ['openid', 'profile']);
    await w.Api.deleteOauth2ScopeMap('wiki', 'it team');
    await w.Api.setOauth2SupScopeMap('wiki', 'it', ['openid']);
    await w.Api.deleteOauth2SupScopeMap('wiki', 'it');
    await w.Api.setOauth2ClaimMap('wiki', 'department', 'it', ['eng']);
    await w.Api.deleteOauth2ClaimMap('wiki', 'department', 'it');
    await w.Api.listServiceAccounts();
    await w.Api.createServiceAccount({ name: 'svc-ci', displayname: 'CI', entryManagedBy: 'svc-managers' });
    await w.Api.listApiTokens('svc-ci');
    await w.Api.generateApiToken('svc-ci', { label: 'ci', expiry: null, readWrite: true, compact: false });
    await w.Api.deleteApiToken('svc-ci', 'tok-1');
    await w.Api.getDomain();

    const at = (m, path) => calls.find((c) => c.method === m && c.url === 'https://idm.example.test/v1' + path);
    assert(at('GET', '/oauth2'), 'GET /v1/oauth2');
    assert(at('GET', '/oauth2/next%20cloud'), 'client name URL-encoded in path');
    assert(at('POST', '/oauth2/_public'), 'create public client endpoint');
    assert(at('POST', '/oauth2/_basic'), 'create basic client endpoint');
    var pub = at('POST', '/oauth2/_public');
    var pubBody = JSON.parse(pub.body);
    assertEq(pubBody.attrs.name[0], 'nc', 'create body is the attrs envelope');
    assertEq(pubBody.attrs.oauth2_rs_origin_landing[0], 'https://c.example.test/cb', 'landing in attrs');
    assertEq(pubBody.attrs.oauth2_strict_redirect_uri[0], 'true', 'strict redirect uri default true (bootstrap-verified shape)');
    var patch = at('PATCH', '/oauth2/nc');
    assert(patch, 'PATCH /oauth2/{rs}');
    assertEq(JSON.parse(patch.body).attrs.oauth2_rs_origin[0], 'https://c.example.test/cb', 'PATCH replace-per-attr envelope');
    assert(at('DELETE', '/oauth2/nc'), 'DELETE client');
    assert(at('GET', '/oauth2/api/_basic_secret'), 'GET basic secret');
    var sm = at('POST', '/oauth2/wiki/_scopemap/it%20team');
    assert(sm, 'scope map POST path (group segment encoded)');
    assertEq(JSON.parse(sm.body)[1], 'profile', 'scope map body is a BARE array of scopes');
    assert(at('DELETE', '/oauth2/wiki/_scopemap/it%20team'), 'scope map DELETE');
    assert(at('POST', '/oauth2/wiki/_sup_scopemap/it'), 'sup scope map POST');
    assert(at('DELETE', '/oauth2/wiki/_sup_scopemap/it'), 'sup scope map DELETE');
    assert(at('POST', '/oauth2/wiki/_claimmap/department/it'), 'claim map POST /_claimmap/{claim}/{group}');
    assert(at('DELETE', '/oauth2/wiki/_claimmap/department/it'), 'claim map DELETE');
    assert(at('GET', '/service_account'), 'list service accounts');
    var svc = at('POST', '/service_account');
    assert(svc, 'create service account POST');
    assertEq(JSON.parse(svc.body).attrs.entry_managed_by[0], 'svc-managers', 'entry_managed_by REQUIRED in create body');
    assert(at('GET', '/service_account/svc-ci/_api_token'), 'list API tokens');
    var gen = at('POST', '/service_account/svc-ci/_api_token');
    var genBody = JSON.parse(gen.body);
    assertEq(genBody.label, 'ci', 'token label');
    assertEq(genBody.expiry, null, 'no expiry serialises as null (ApiTokenGenerate serde timestamp option)');
    assertEq(genBody.read_write, true, 'read_write flag');
    assertEq(genBody.compact, false, 'compact flag');
    assert(at('DELETE', '/service_account/svc-ci/_api_token/tok-1'), 'delete API token by id');
    assert(at('GET', '/domain'), 'GET /v1/domain');
  });

  await test('API client: group payloads never send displayname (ACP-illegal on groups)', async () => {
    // Groups have no writable displayname upstream: dl14/dl15
    // idm_acp_group_manage create/modify attrs = Name/Description/Mail/
    // Member/EntryManagedBy (no DisplayName) and the delegation ACP
    // idm_acp_group_entry_manager allows Description/Member only — sending
    // it was a guaranteed 403 for group admins (caught by the first real
    // CI integration run on kanidm/server:1.11.0).
    const calls = [];
    const w = loadModules({
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, body: init.body });
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' };
      }
    });
    w.Store.user = { token: 'x' };
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w.Api.createGroup({ name: 'team', displayname: 'Team', description: 'd', entryManagedBy: 'staff' });
    await w.Api.updateGroup('team', { displayname: 'T2', description: 'd2' });
    const cAttrs = JSON.parse(calls[0].body).attrs;
    assert(calls[0].url === 'https://idm.example.test/v1/group', 'group create URL');
    assert(Array.isArray(cAttrs.name) && cAttrs.name[0] === 'team', 'group create sends name');
    assert(!('displayname' in cAttrs), 'group create MUST NOT send displayname (403 upstream)');
    assert(cAttrs.description && cAttrs.description[0] === 'd', 'group create description');
    const uAttrs = JSON.parse(calls[1].body).attrs;
    assert(!('displayname' in uAttrs), 'group update MUST NOT send displayname (403 upstream)');
    assert(uAttrs.description && uAttrs.description[0] === 'd2', 'group update description');
  });

  await test('RBAC: oauth2 + service-account role gates', () => {
    const w = loadModules({});
    w.Store.setUser({ name: 'a', roles: ['idm_oauth2_admins'], token: 'x', authMethod: 'sso' });
    assert(w.Store.canManageOauth2(), 'idm_oauth2_admins -> manage oauth2');
    assert(!w.Store.canManageServiceAccounts(), 'oauth role != service accounts');
    w.Store.setUser({ name: 'b', roles: ['idm_service_account_admins'], token: 'x', authMethod: 'sso' });
    assert(w.Store.canManageServiceAccounts(), 'idm_service_account_admins -> manage svc accounts');
    assert(!w.Store.canManageOauth2(), 'svc role != oauth2');
    w.Store.setUser({ name: 'c', roles: ['idm_admins', 'idm_people_admins'], token: 'x', authMethod: 'sso' });
    assert(!w.Store.canManageOauth2(), 'idm_admins has NO oauth2 power (builtin ACPs)');
    assert(!w.Store.canManageServiceAccounts(), 'idm_admins has NO service-account power');
    w.Store.setUser({ name: 'd', roles: ['domain_admins'], token: 'x', authMethod: 'sso' });
    assert(w.Store.canDomainAdmin(), 'domain_admins -> domain settings');
    assert(!w.Store.canManageOauth2(), 'domain_admins != oauth2 power');
    w.Store.setUser({ name: 'e', roles: ['idm_admins'], token: 'x', authMethod: 'sso' });
    assert(!w.Store.canDomainAdmin(), 'idm_admins has NO domain power (upstream nesting: system_admins only — groups.rs)');
  });

  await test('API client: credential status + domain attr wiring (verified v1.3 contracts)', async () => {
    // GET /v1/person/{id}/_credential/_status (v1.rs:1541, identical
    // 1.10/1.11); domain _attr GET Option<Vec<String>> / PUT bare array,
    // booleans as "true"/"false" (v1.rs:2499+, libs/client/src/domain.rs).
    const calls = [];
    const w = loadModules({
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, body: init.body });
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' };
      }
    });
    w.Store.user = { token: 'x' };
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w.Api.getCredentialStatus('b ob');
    await w.Api.getDomainAttr('domain_allow_account_recovery');
    await w.Api.putDomainAttr('domain_allow_account_recovery', ['true']);
    assertEq(calls[0].url, 'https://idm.example.test/v1/person/b%20ob/_credential/_status', 'cred status URL encoded');
    assertEq(calls[0].method, 'GET', 'cred status method');
    assertEq(calls[1].url, 'https://idm.example.test/v1/domain/_attr/domain_allow_account_recovery', 'domain attr URL');
    assertEq(calls[2].method, 'PUT', 'domain attr PUT method');
    assertEq(calls[2].body, '["true"]', 'domain attr PUT bare-array body');
  });

  await test('validation: oauth client / service account / api token forms', () => {
    const w = loadModules({});
    const V = w.Validation;
    assert(!V.oauthClientForm({ name: 'Bad Name', displayname: 'X', originLanding: 'https://a.example.test/' }).ok, 'id with caps rejected');
    assert(!V.oauthClientForm({ name: 'nc', displayname: 'X', originLanding: 'http://a.example.test/' }).ok, 'http landing rejected — Kanidm requires https');
    assert(!V.oauthClientForm({ name: 'nc', displayname: 'X', originLanding: 'not-a-url' }).ok, 'garbage landing rejected');
    assert(V.oauthClientForm({ name: 'nc', displayname: 'X', originLanding: 'https://a.example.test/cb' }).ok, 'https landing accepted');
    assert(!V.serviceAccountForm({ name: 'svc-ci', displayname: 'CI', entryManagedBy: '' }).ok, 'managed-by REQUIRED (server rejects empty)');
    assert(V.serviceAccountForm({ name: 'svc-ci', displayname: 'CI', entryManagedBy: 'svc-managers' }).ok, 'valid svc account form');
    assert(!V.apiTokenForm({ label: '', expiry: '' }).ok, 'token label required');
    assert(!V.apiTokenForm({ label: 'ci', expiry: 'next friday' }).ok, 'token expiry must be a real date when present');
    assert(V.apiTokenForm({ label: 'ci', expiry: '' }).ok, 'empty expiry = never expires (allowed)');
    assert(!V.tokenList('openid "profile"', 'scopes').ok, 'quote chars rejected in scope list');
    assert(V.tokenList('openid profile,email groups', 'scopes').ok, 'space/comma separated scopes ok');
    assertEq(V.parseTokenList('a b,c').length, 3, 'token list parser');
  });

  await test('validation: domain settings form', () => {
    const env = loadModules({});
    assert(env.Validation.domainSettingsForm({ domainDisplayName: 'Acme IdM' }).ok, 'plain name ok');
    assert(env.Validation.domainSettingsForm({ domainDisplayName: '' }).ok, 'empty = leave unset');
    assert(!env.Validation.domainSettingsForm({ domainDisplayName: 'x'.repeat(300) }).ok, 'overly long rejected');
  });

  await test('config: idleTimeoutMin parsing and clamping', () => {
    // Default = disabled.
    let w = loadModules({});
    assertEq(w.ShenaConfig.idleTimeoutMin(), 0, 'default 0 (disabled)');
    w.SHENASA_CONFIG.idleTimeoutMin = '30';
    assertEq(w.ShenaConfig.idleTimeoutMin(), 30, 'string minutes parsed');
    w.SHENASA_CONFIG.idleTimeoutMin = '99999';
    assertEq(w.ShenaConfig.idleTimeoutMin(), 1440, 'clamped at 24h');
    w.SHENASA_CONFIG.idleTimeoutMin = '-5';
    assertEq(w.ShenaConfig.idleTimeoutMin(), 0, 'negative means disabled');
    w.SHENASA_CONFIG.idleTimeoutMin = 'abc';
    assertEq(w.ShenaConfig.idleTimeoutMin(), 0, 'garbage means disabled');
    // Only allowed keys are persisted — idleTimeoutMin must be among them.
    w.ShenaConfig.save({ idleTimeoutMin: '15', sneakyKey: 'x' });
    const stored = JSON.parse(w.localStorage.getItem('shenasa.config'));
    assertEq(stored.idleTimeoutMin, '15', 'idle timeout persisted');
    assertEq(typeof stored.sneakyKey, 'undefined', 'unknown keys rejected');
    assertEq(typeof w.ShenaConfig.locale(), 'string', 'locale getter exists');
  });

  await test('config: rejects javascript/data/remote-http apiUrl and redirect', () => {
    const w = loadModules({});
    assert(w.ShenaConfig.isSafeHttpUrl('https://idm.example.com/v1'), 'https ok');
    assert(w.ShenaConfig.isSafeHttpUrl('http://localhost:8080/v1'), 'loopback http ok');
    assert(w.ShenaConfig.isSafeHttpUrl('http://127.0.0.1/v1'), '127.0.0.1 ok');
    assert(!w.ShenaConfig.isSafeHttpUrl('javascript:alert(1)'), 'javascript rejected');
    assert(!w.ShenaConfig.isSafeHttpUrl('data:text/html,x'), 'data rejected');
    assert(!w.ShenaConfig.isSafeHttpUrl('http://evil.example.com/v1'), 'remote http rejected');
    const merged = w.ShenaConfig.resolve({}, '?apiUrl=javascript:alert(1)&oidcRedirectUri=data:text/html,x');
    assertEq(merged.apiUrl, 'https://idm.example.com/v1', 'bad apiUrl falls back to default');
    assertEq(merged.oidcRedirectUri, 'https://idm.example.com/oauth2/redirect', 'bad redirect falls back');
    const q = w.ShenaConfig.parseQuery('?apiUrl=https://idm.test/v1&bad=%E0%A4%A');
    assertEq(q.apiUrl, 'https://idm.test/v1', 'valid pair kept beside a malformed one');
    assertEq(typeof q.bad, 'undefined', 'malformed percent-encoding dropped, no throw');
    assert(!w.Validation.serviceUrl('javascript:alert(1)', 'API').ok, 'serviceUrl rejects javascript');
    assert(w.Validation.serviceUrl('https://idm.example.com/v1', 'API').ok, 'serviceUrl accepts https');
  });

  await test('auth: SSO/logout refuse a non-http(s) origin', async () => {
    const w = loadModules({
      location: { origin: 'https://admin.example.test', assign() { throw new Error('must not navigate'); } }
    });
    w.SHENASA_CONFIG.apiUrl = 'javascript:alert(1)';
    let threw = null;
    try { await w.Auth.startSsoLogin(); } catch (e) { threw = e; }
    assert(threw && /https/i.test(threw.message), 'SSO start refuses javascript origin');
    w.Store.setUser({ name: 'a', roles: [], token: '', authMethod: 'sso' });
    const res = await w.Auth.signOut();
    assertEq(res.logoutUrl, null, 'logout URL suppressed for an unsafe origin');
  });

  await test('API client: empty mail PATCH is a purge array, not a skip', async () => {
    const calls = [];
    const w = loadModules({
      fetch: async (url, init) => {
        calls.push({ url, method: init.method, body: init.body });
        return { ok: true, status: 200, headers: { get: () => null }, text: async () => '{}' };
      }
    });
    w.Store.user = { token: 'x' };
    w.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    await w.Api.updatePerson('alice', { mail: '' });
    const body = JSON.parse(calls[0].body);
    assert(Array.isArray(body.attrs.mail) && body.attrs.mail.length === 0,
      'empty mail serialises as [] (Kanidm attribute purge)');
  });

  await test('config: locale allow-list and sanitisation', () => {
    let w = loadModules({});
    assertEq(w.ShenaConfig.locale(), '', 'empty locale by default');
    // Saved like any other allowed key.
    w.ShenaConfig.save({ locale: 'de' });
    assertEq(JSON.parse(w.localStorage.getItem('shenasa.config')).locale, 'de', 'locale persisted');
    // Query/config values shaped like path traversal are dropped at load.
    w = loadModules({ location: { search: '?locale=..%2F..%2Fetc', hash: '', pathname: '/', href: 'http://localhost/' } });
    assertEq(w.ShenaConfig.locale(), '', 'traversal-shaped locale rejected');
    w = loadModules({ location: { search: '?locale=pt-BR', hash: '', pathname: '/', href: 'http://localhost/' } });
    assertEq(w.ShenaConfig.locale(), 'pt-BR', 'BCP-47 shaped locale accepted');
  });

  await test('api: in-flight GET de-duplication (no caching beyond flight)', async () => {
    const env = loadModules({});
    env.SHENASA_CONFIG.apiUrl = 'https://idm.example.test/v1';
    let fetches = 0;
    env.fetch = async () => {
      fetches++;
      return { status: 200, ok: true, statusText: 'OK', headers: { get: () => null }, text: async () => '[]' };
    };
    // Two concurrent identical GETs share ONE underlying fetch.
    await Promise.all([env.Api.listPeople(), env.Api.listPeople()]);
    assertEq(fetches, 1, 'concurrent identical GETs de-duplicated to one fetch');
    // After the first settles, the NEXT call is a real fetch again (cleared).
    await env.Api.listPeople();
    assertEq(fetches, 2, 'no caching beyond the in-flight window');
    // Writes are never de-duplicated.
    env.Store.setUser({ name: 'a', display_name: 'A', mail: '', roles: [], token: 't0k', authMethod: 'sso' });
    await Promise.allSettled([env.Api.listRecycled(), env.Api.listGroups()]);
    assertEq(fetches, 4, 'different endpoints run in parallel');
  });

  await test('deploy: security headers and no TLS verification bypass', () => {
    const caddy = readFile('deploy/Caddyfile.example');
    const nginx1 = readFile('deploy/nginx/single-origin.conf.example');
    const nginx2 = readFile('deploy/nginx/two-domain.conf.example');
    for (const [name, text] of [['Caddyfile', caddy], ['nginx single-origin', nginx1], ['nginx two-domain', nginx2]]) {
      const low = text.toLowerCase();
      assertIncludes(low, 'strict-transport-security', name + ' HSTS');
      assertIncludes(low, 'x-content-type-options', name + ' nosniff');
      assertIncludes(low, 'x-frame-options', name + ' frame deny');
      assertIncludes(low, 'referrer-policy', name + ' referrer policy');
      assertIncludes(low, 'permissions-policy', name + ' permissions policy');
      assertIncludes(low, 'content-security-policy', name + ' CSP');
    }
    // Clickjacking protection via the CSP HEADER (invalid inside <meta>).
    assertIncludes(caddy.toLowerCase(), "frame-ancestors 'none'", 'Caddy CSP header frame-ancestors');
    // No production config may disable TLS verification.
    const deployFiles = [
      'deploy/server.toml.example', 'deploy/docker-compose.yml', 'deploy/Caddyfile.example',
      'deploy/setup.sh', 'deploy/bootstrap.sh', 'deploy/seed.sh',
      'deploy/nginx/single-origin.conf.example', 'deploy/nginx/two-domain.conf.example'
    ];
    for (const f of deployFiles) {
      const text = readFile(f);
      if (/tls_insecure_skip_verify\s*=\s*true/i.test(text)) {
        throw new Error(`${f} enables tls_insecure_skip_verify`);
      }
    }
    const compose = readFile('deploy/docker-compose.yml');
    assertIncludes(compose, 'kanidm/server', 'compose uses real Kanidm image');
    // Docker Hub tags for kanidm/server have NO "v" prefix (verified against
    // the Docker Hub API: :1.10.5 exists, :v1.10.5 is HTTP 404). The tag
    // must be a concrete pinned release — never a bare/:latest/:devel drift
    // and never a nonexistent "vX.Y.Z" reference (F5 shipped this bug).
    const imgMatch = compose.match(/image:\s*kanidm\/server:([^\s"']+)/);
    assert(imgMatch, 'compose pins a kanidm/server tag');
    const imgTag = imgMatch[1];
    assert(/^\d+\.\d+\.\d+$/.test(imgTag), `compose tag "${imgTag}" is a pinned semver release`);
    assert(!/^v/.test(imgTag), `compose tag "${imgTag}" must not use the git-style "v" prefix (Docker Hub has none)`);
    assert(imgTag !== 'latest' && imgTag !== 'devel', 'compose tag is not a drifting channel');
    // The pinned release line must be one Shenasa declares support for —
    // parsed straight from js/store.js so the two can never drift apart.
    const storeSrc = readFile('js/store.js');
    const supBlock = storeSrc.match(/SUPPORTED_KANIDM:\s*\[\[([\s\S]*?)\]\]/);
    assert(supBlock, 'store.js exposes SUPPORTED_KANIDM');
    const supportedLines = [...supBlock[1].matchAll(/(\d+)\s*,\s*(\d+)/g)].map((m) => `${m[1]}.${m[2]}`);
    const pinnedLine = imgTag.split('.').slice(0, 2).join('.');
    assert(supportedLines.includes(pinnedLine),
      `compose pin ${imgTag} must sit on a supported Kanidm line (${supportedLines.join(' / ')})`);
    // setup.sh must structurally prevent Kanidm DOWNGRADES: refuse a pin
    // older than the deployed image, and diagnose the one-way-migration
    // crash loop on readiness timeout (MG0010DowngradeNotAllowed is the
    // exact upstream refusal, observed live: domain 15 → target 14).
    const setupSh = readFile('deploy/setup.sh');
    assertIncludes(setupSh, 'docker inspect', 'setup.sh reads the deployed image tag');
    assertIncludes(setupSh, 'sort -V', 'setup.sh semver-compares image tags');
    assertIncludes(setupSh, 'refusing to DOWNGRADE Kanidm', 'setup.sh aborts on an older image pin');
    assertIncludes(setupSh, 'MG0010DowngradeNotAllowed', 'setup.sh diagnoses the downgrade crash loop');
    assertIncludes(setupSh, 'upgrade-policy', 'setup.sh references the upstream upgrade policy');
    // The SPA uses relative asset paths, so every single-origin config must
    // redirect the exact path /admin to /admin/ — otherwise the login page
    // renders blank (assets resolve to /js/... and 404 on the Kanidm proxy).
    // Regression: observed live on the first single-origin deployment.
    const singleOrigin = [
      ['setup.sh (generated Caddyfile)', setupSh],
      ['Caddyfile.example', caddy],
      ['nginx single-origin', nginx1]
    ];
    for (const [name, text] of singleOrigin) {
      assert(/redir \/admin \/admin\/ 308|return 301 \/admin\//.test(text),
        `${name} redirects /admin -> /admin/`);
    }
    assert(!/@admin path \/admin\s/.test(setupSh),
      'setup.sh must not serve the SPA on the exact /admin path (no trailing slash)');
    // v1.3 CSP tightening: every served CSP uses style-src 'self' with NO
    // unsafe-inline — inline styles must have been fully eliminated.
    for (const [cspName, cspText] of [
      ['setup.sh (generated Caddyfile)', setupSh], ['Caddyfile.example', caddy],
      ['Caddyfile.ui', readFile('deploy/Caddyfile.ui')],
      ['nginx single-origin', nginx1], ['nginx two-domain', nginx2]
    ]) {
      assertIncludes(cspText, "style-src 'self'", cspName + ' style-src self');
      assert(cspText.indexOf('unsafe-inline') < 0, cspName + ' has no unsafe-inline');
    }
    for (const f of JS_FILES) {
      const src = readFile(path.join('js', f));
      assert(src.indexOf('style="') < 0, f + ' builds no style= attributes');
      assert(!/setAttribute\(['"]style['"]/.test(src), f + ' no setAttribute(style)');
      assert(!/\.style\.cssText\s*=/.test(src), f + ' no cssText assignment');
    }
    const serverToml = readFile('deploy/server.toml.example');
    assertIncludes(serverToml, 'tls_chain', 'server.toml TLS chain');
    assertIncludes(serverToml, 'bindaddress', 'server.toml bind address');
  });

  await test('index.html: CSP, script order, no inline scripts', () => {
    const html = readFile('index.html');
    assertIncludes(html, "script-src 'self'", 'CSP script-src self');
    // frame-ancestors is invalid in <meta> CSP (browsers warn + ignore);
    // it must instead come from the HTTP header in the deploy configs.
    const m = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
    assert(m, 'meta CSP present');
    assert(m[1].indexOf('frame-ancestors') < 0, 'no frame-ancestors in the meta CSP value');
    assertIncludes(html, "img-src 'self' data:", 'CSP img-src allows data: QR');
    assertIncludes(m[1], "style-src 'self'", 'style-src locked to self');
    assertNotIncludes(m[1], 'unsafe-inline', 'v1.3: no unsafe-inline anywhere in the CSP');
    assertNotIncludes(html, 'style="', 'no inline style attributes in markup');
    assertNotIncludes(html.toLowerCase(), '<style', 'no <style> element');
    for (const f of JS_FILES) assertIncludes(html, `src="js/${f}"`, `references js/${f}`);
    assertIncludes(html, 'href="css/styles.css"', 'references styles.css');
    const scripts = [...html.matchAll(/<script src="js\/([a-z]+\.js)"><\/script>/g)].map((m) => m[1]);
    assert(scripts.indexOf('config.js') < scripts.indexOf('api.js'), 'config before api');
    assert(scripts.indexOf('ui.js') < scripts.indexOf('pages.js'), 'ui before pages');
    assert(scripts.indexOf('pages.js') < scripts.indexOf('app.js'), 'pages before app');
  });

  await test('CI: shell scripts run under bash; integration image pinned', () => {
    // Ubuntu's sh is dash and aborts on `set -o pipefail` — bash-only
    // scripts must be invoked with bash explicitly (this exact bug kept
    // the real integration suite from ever executing before v1.1.0;
    // observed on the first GitHub CI run: "Illegal option -o pipefail").
    const ci = readFile('.github/workflows/ci.yml');
    assert(!/run:\s*sh\s+\S+\.sh/.test(ci), 'CI never invokes .sh scripts via sh (dash)');
    assertIncludes(ci, 'bash test/integration.sh', 'CI runs the integration suite via bash');
    const it = readFile('test/integration.sh');
    assertIncludes(it, '#!/usr/bin/env bash', 'integration.sh declares bash');
    assertIncludes(it, 'set -euo pipefail', 'integration.sh uses pipefail (bash-only)');
    const img = it.match(/SHENASA_IT_IMAGE:-kanidm\/server:([^}\s]+)\}/);
    assert(img, 'integration.sh exposes a default Kanidm image');
    assert(/^\d+\.\d+\.\d+$/.test(img[1]), `integration default image is a pinned release (${img[1]}), never :latest`);
    // Create envelope verified against libs/client/src/oauth.rs — attrs are
    // name/displayname/oauth2_rs_origin_landing; the internal class attr
    // (oauth2_rs_name) is rejected by the schema on create. Match the
    // attribute-usage shape only (comments above may name it in prose).
    assert(!/oauth2_rs_name\s*:/.test(it), 'integration.sh must not send oauth2_rs_name on create');
    assertIncludes(it, '_scopemap/', 'integration.sh grants scopes via the dedicated endpoint');
  });

  await test('deploy hardening: secret redaction, file modes, container hardening', () => {
    // Dev server: localhost-only bind and it must never serve the TLS
    // private key directory.
    const serve = readFile('scripts/serve.js');
    assertIncludes(serve, '127.0.0.1', 'dev server binds localhost only');
    assertIncludes(serve, 'deploy/tls', 'dev server refuses to serve deploy/tls');
    // bootstrap.sh: recover-account failures are redacted; secrets never
    // appear in argv (jq --arg and curl -H "Authorization: …" leak into the
    // process list, which other local users can read).
    const bootstrap = readFile('deploy/bootstrap.sh');
    assertIncludes(bootstrap, 'REDACTED', 'bootstrap redacts password-like output on failure');
    assert(!/--arg\s+pw\b/.test(bootstrap), 'password piped into jq, never --arg (argv leak)');
    assert(!/-H "Authorization: Bearer \$TOKEN"/.test(bootstrap), 'bearer token not in argv');
    assertIncludes(bootstrap, '-H @"$HDR_FILE"', 'bearer token passed via a 0600 -H @file');
    const seed = readFile('deploy/seed.sh');
    assert(!/--arg\s+pw\b/.test(seed), 'seed password piped into jq, never --arg');
    assertIncludes(seed, '-H @"$HDR_FILE"', 'seed bearer token passed via a 0600 -H @file');
    assertIncludes(seed, 'validate_name', 'seed validates names before interpolation');
    // setup.sh: private umask for generated TLS material and a sanity check
    // that the staged config substitution actually applied.
    const setup = readFile('deploy/setup.sh');
    assertIncludes(setup, 'umask 077', 'setup runs with a private umask');
    assertIncludes(setup, '--no-local-ca', 'setup can drop a stale local CA');
    assertIncludes(setup, 'grep -q "apiUrl:', 'setup verifies the config.js substitution applied');
    // Containers: no-new-privileges everywhere, minimal caps for Caddy, and
    // the upstream healthcheck so a crash-looping Kanidm is reported.
    const compose = readFile('deploy/docker-compose.yml');
    const securityOpts = (compose.match(/no-new-privileges/g) || []).length;
    assert(securityOpts >= 2, 'both services get no-new-privileges');
    assertIncludes(compose, 'cap_drop', 'Caddy drops all capabilities');
    assertIncludes(compose, 'NET_BIND_SERVICE', 'Caddy keeps only the port-binding cap');
    assertIncludes(compose, '"scripting", "healthcheck"', 'Kanidm healthcheck is the upstream one');
    assertIncludes(compose, 'test: ["CMD", "/sbin/kanidmd", "scripting", "healthcheck"]', 'Kanidm healthcheck command shape');
    // nginx single-origin: the SPA location defines its own add_header set —
    // nginx drops inherited add_header lines as soon as a location declares
    // any, so HSTS must be repeated inside location /admin/.
    const nginx1 = readFile('deploy/nginx/single-origin.conf.example');
    const adminBlock = nginx1.slice(nginx1.indexOf('location /admin/'));
    assertIncludes(adminBlock, 'Strict-Transport-Security', 'SPA location re-declares HSTS (add_header inheritance)');
    // Splunk templates: exact image pin, env-injected token, no token in files.
    const splunkOverride = readFile('deploy/splunk/docker-compose.splunk.yml');
    assert(/otel\/opentelemetry-collector-contrib:\d+\.\d+\.\d+/.test(splunkOverride), 'collector image pinned to an exact version');
    assertNotIncludes(splunkOverride, ':latest', 'collector never tracks :latest');
    assertIncludes(splunkOverride, 'SPLUNK_HEC_TOKEN', 'HEC token injected via the environment');
    const otelCfg = readFile('deploy/splunk/otel-collector-config.yml.example');
    assertIncludes(otelCfg, 'token: "${env:SPLUNK_HEC_TOKEN}"', 'collector config reads the token from the env');
    const splunkFiles = fs.readdirSync(path.join(ROOT, 'deploy', 'splunk'));
    for (const f of splunkFiles) {
      // Strip the ${env:…} placeholders first, then require that no literal
      // token value remains in any shipped template.
      const stripped = readFile(path.join('deploy', 'splunk', f)).replace(/\$\{env:[^}]*\}/g, '');
      assert(!/token:\s*["']?[A-Za-z0-9]{16,}/.test(stripped), f + ' contains no literal HEC token');
    }
  });

  await test('privacy: no private deployment identifiers in shipped sources', () => {
    // Nothing in the public repo may name a real deployment (internal
    // domains, hostnames); shipped defaults use *.example.com placeholders.
    const files = ['index.html', 'README.md', 'SECURITY.md', 'CHANGELOG.md', 'css/styles.css',
      'deploy/setup.sh', 'deploy/bootstrap.sh', 'deploy/seed.sh', 'deploy/README.md',
      'deploy/docker-compose.yml', 'deploy/server.toml.example', 'deploy/Caddyfile.example',
      'deploy/Caddyfile.ui', 'deploy/Dockerfile.ui',
      'deploy/nginx/single-origin.conf.example', 'deploy/nginx/two-domain.conf.example',
      'docs/ROADMAP.md', 'docs/USER-GUIDE.md'].concat(JS_FILES.map((f) => 'js/' + f));
    for (const f of files) {
      const m = readFile(f).match(/avvalman|fastcreate/i);
      if (m) throw new Error(`${f} leaks a private deployment identifier: "${m[0]}"`);
    }
    const cfg = readFile('js/config.js');
    assertIncludes(cfg, "apiUrl: 'https://idm.example.com/v1'", 'config.js default apiUrl is the example placeholder');
    assertIncludes(cfg, "oidcRedirectUri: 'https://idm.example.com/oauth2/redirect'", 'config.js default redirect is the example placeholder');
  });

  await test('source: English-only (no Persian characters)', () => {
    for (const f of ['index.html', 'css/styles.css', ...JS_FILES.map((x) => 'js/' + x),
      'README.md', 'deploy/README.md', 'deploy/terminal-bridge/server.js', 'deploy/terminal-bridge/README.md']) {
      const text = readFile(f);
      const m = /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.exec(text);
      if (m) throw new Error(`${f} contains Persian/Arabic character U+${m[0].charCodeAt(0).toString(16)}`);
    }
  });

  await test('Phase 1: sign-out revokes bearer token via GET /v1/logout', async () => {
    const seen = [];
    const env = loadModules({
      location: { search: '?apiUrl=https://idm.example.test/v1', origin: 'https://idm.example.test', hash: '', pathname: '/admin/', href: 'https://idm.example.test/admin/' },
      fetch: async (url, init) => {
        seen.push({ url, auth: init && init.headers && init.headers.Authorization });
        return { ok: true, status: 200, text: async () => '' };
      }
    });
    env.Store.setUser({ name: 'alice', roles: ['idm_admins'], token: 'UAT-SECRET-1', authMethod: 'passkey' });
    const res = await env.Auth.signOut();
    assertEq(res.serverLogout, true, 'same-origin server logout succeeded');
    assert(seen.some((c) => c.url === 'https://idm.example.test/v1/logout' && c.auth === 'Bearer UAT-SECRET-1'),
      'GET /v1/logout called with Bearer token before clearing store');
    assert(seen.some((c) => c.url === 'https://idm.example.test/ui/logout'), 'GET /ui/logout also called');
    assert(!env.Store.isSignedIn(), 'local session cleared');
  });

  await test('Phase 1: 403 toast distinguishes GET reads vs write operations', () => {
    const toasts = [];
    const env = loadModules({
      document: {
        readyState: 'loading',
        addEventListener() {},
        createElement: () => ({
          setAttribute() {}, className: '',
          classList: { add() {}, remove() {} },
          set textContent(v) { toasts.push(v); },
          appendChild() {}, addEventListener() {}, style: {},
          parentNode: null, ownerDocument: null
        }),
        querySelector: () => null,
        body: { appendChild() {} }
      }
    });
    env.Store.setUser({ name: 'alice', roles: [], token: 't', authMethod: 'sso' });
    env.Store.setWriteExpiry(0);
    env.Ui.handleError(new env.Api.ApiError(403, 'Forbidden', '403', 'GET'), 'people');
    assert(toasts.some((m) => /idm_people_admins/.test(m)), 'GET 403 shows role error, not read-only step-up');
    toasts.length = 0;
    env.Ui.handleError(new env.Api.ApiError(403, 'Forbidden', '403', 'POST'), 'people');
    assert(toasts.some((m) => /Unlock write access/.test(m)), 'POST 403 on read-only session points at step-up');
  });

  await test('Phase 1: deploy hardening & Topology B /ui/* proxy fixes', () => {
    const boot = readFile('deploy/bootstrap.sh');
    assertIncludes(boot, '-d @-', 'bootstrap.sh pipes credentials via stdin');
    assertIncludes(boot, 'idm_oauth2_admins', 'bootstrap.sh maps v1.1+ roles');
    const seed = readFile('deploy/seed.sh');
    assertIncludes(seed, '-d @-', 'seed.sh pipes credentials via stdin');
    assertNotIncludes(seed, 'displayname:["Shenasa operators"]', 'seed.sh does not send illegal displayname on groups');
    const caddy = readFile('deploy/Caddyfile.example');
    assertIncludes(caddy, '/ui/*', 'Caddyfile Topology B proxies /ui/*');
    const nginx2 = readFile('deploy/nginx/two-domain.conf.example');
    assertIncludes(nginx2, 'X-KANIDM-VERSION', 'nginx two-domain exposes X-KANIDM-VERSION');
    assertIncludes(nginx2, 'Vary "Origin"', 'nginx two-domain sets Vary: Origin');
    assertIncludes(nginx2, '|ui|', 'nginx two-domain Mode 1 proxies /ui/*');
  });

  await test('Phase 2: Console tokenizer, REST command execution, WS URL validation & RBAC', async () => {
    const env = loadModules();
    assertEq(env.ShenaConfig.isSafeWsUrl('wss://idm.example.com/admin/terminal/ws'), true, 'wss:// allowed');
    assertEq(env.ShenaConfig.isSafeWsUrl('ws://localhost:8085/ws'), true, 'ws://localhost allowed');
    assertEq(env.ShenaConfig.isSafeWsUrl('ws://idm.example.com/ws'), false, 'remote plain ws:// rejected');
    assertEq(env.ShenaConfig.isSafeWsUrl('javascript:alert(1)'), false, 'javascript: rejected');

    env.Store.setUser({ name: 'bob', roles: [], token: 't', authMethod: 'sso' });
    assertEq(env.Store.canUseConsole(), false, 'plain user cannot open console');
    env.Store.setUser({ name: 'alice', roles: ['idm_admins'], token: 't', authMethod: 'sso' });
    assertEq(env.Store.canUseConsole(), true, 'admin can open console');

    const toks = env.ShenaConsole.tokenize('kanidm person create alice "Alice Smith" alice@example.com');
    assertEq(toks.length, 6, 'tokenized quoted args');
    assertEq(toks[4], 'Alice Smith', 'quotes stripped cleanly');

    let quoteErr = false;
    try { env.ShenaConsole.tokenize('kanidm person get "unterminated'); } catch (e) { quoteErr = true; }
    assert(quoteErr, 'unterminated quote throws');

    const calls = [];
    env.Api.listPeople = async () => { calls.push('listPeople'); return [{ attrs: { name: ['alice'] } }]; };
    env.Api.addGroupMembers = async (g, ms) => { calls.push(['addGroupMembers', g, ms]); return null; };
    env.Api.rawSearch = async (f) => { calls.push(['rawSearch', f]); return []; };
    env.Api.rawRequest = async (m, p) => { calls.push(['rawRequest', m, p]); return { ok: true }; };

    const rHelp = await env.ShenaConsole.execute('help');
    assertIncludes(rHelp.text, 'kanidm raw search', 'help lists raw search');
    const rList = await env.ShenaConsole.execute('kanidm person list');
    assertIncludes(rList.text, 'alice', 'person list returns JSON');
    await env.ShenaConsole.execute('group add-members devs alice bob');
    assertEq(calls[1][0], 'addGroupMembers', 'group add-members wired');
    assertEq(calls[1][2].length, 2, 'two members passed');
    await env.ShenaConsole.execute('kanidm raw search {"pres":"name"}');
    assertEq(calls[2][0], 'rawSearch', 'raw search wired');
    await env.ShenaConsole.execute('api GET /v1/domain');
    assertEq(calls[3][0], 'rawRequest', 'direct api GET wired');
  });

  await test('Phase 3: Kanidm 1.12 compatibility & extended API surface (SSH, POSIX, UAT, System, Sync)', async () => {
    const reqs = [];
    const env = loadModules({
      location: { search: '?apiUrl=https://idm.example.test/v1', origin: 'https://idm.example.test', hash: '', pathname: '/', href: 'https://idm.example.test/' },
      fetch: async (url, init) => {
        reqs.push({ method: init.method, url, body: init.body });
        return {
          ok: true, status: 200,
          headers: { get: (h) => h.toLowerCase() === 'x-kanidm-version' ? '1.12.4' : null },
          text: async () => '{}'
        };
      }
    });
    env.Store.setUser({ name: 'admin', roles: ['system_admins', 'domain_admins', 'idm_unix_admins', 'idm_account_policy_admins'], token: 'tok', authMethod: 'passkey' });
    assert(env.Store.canSystemAdmin(), 'system admin gate');
    assert(env.Store.canManageUnix(), 'unix admin gate');
    assert(env.Store.canManageAccountPolicy(), 'account policy gate');

    await env.Api.listUserAuthTokens('alice');
    await env.Api.revokeUserAuthToken('alice', 'sess-1');
    await env.Api.addPersonSshKey('alice', 'laptop', 'ssh-ed25519 AAAA');
    await env.Api.extendPersonUnix('alice', { gidnumber: 1001, shell: '/bin/bash' });
    await env.Api.extendGroupUnix('devs', { gidnumber: 2001 });
    await env.Api.putGroupAttr('devs', 'account_policy_pw_min_length', ['14']);
    await env.Api.getSystem();
    await env.Api.listSchemaAttrs();
    await env.Api.listAccessProfiles();
    await env.Api.listSyncAccounts();

    assertEq(env.Store.serverVersion, '1.12.4', 'detected 1.12.4 from header');
    assertEq(env.Store.serverCompat(), 'supported', 'Kanidm 1.12.x marked supported');
    assertEq(reqs[0].url, 'https://idm.example.test/v1/account/alice/_user_auth_token', 'list UATs URL');
    assertEq(reqs[1].method, 'DELETE', 'revoke UAT uses DELETE');
    assertEq(reqs[2].url, 'https://idm.example.test/v1/person/alice/_ssh_pubkeys', 'add SSH key URL');
    assertEq(reqs[3].url, 'https://idm.example.test/v1/person/alice/_unix', 'person unix URL');
    assertEq(reqs[4].url, 'https://idm.example.test/v1/group/devs/_unix', 'group unix URL');
    assertEq(reqs[5].method, 'PUT', 'group attr policy uses PUT');
    assertEq(reqs[6].url, 'https://idm.example.test/v1/system', 'system URL');
    assertEq(reqs[7].url, 'https://idm.example.test/v1/schema/attributetype', 'schema attr URL');
    assertEq(reqs[8].url, 'https://idm.example.test/v1/access_profile', 'access profile URL');
    assertEq(reqs[9].url, 'https://idm.example.test/v1/sync_account', 'sync account URL');
  });

  await test('Account Policies & Full Service Account lifecycle (source-verified against Kanidm 1.12.4)', async () => {
    const reqs = [];
    const env = loadModules({
      location: { search: '?apiUrl=https://idm.example.test/v1', origin: 'https://idm.example.test', hash: '', pathname: '/', href: 'https://idm.example.test/' },
      fetch: async (url, init) => {
        reqs.push({ method: init.method, url, body: init.body });
        return { ok: true, status: 200, text: async () => '{}' };
      }
    });
    env.Store.setUser({ name: 'admin', roles: ['idm_account_policy_admins', 'idm_service_account_admins', 'idm_group_admins'], token: 'tok', authMethod: 'passkey' });

    // Effective policy computation (strictest wins across multiple account_policy groups)
    const g1 = { attrs: { class: ['group', 'account_policy'], credential_type_minimum: ['mfa'], authsession_expiry: ['86400'], privilege_expiry: ['600'], auth_password_minimum_length: ['12'], allow_primary_cred_fallback: ['true'] } };
    const g2 = { attrs: { class: ['group', 'account_policy'], credential_type_minimum: ['passkey'], authsession_expiry: ['3600'], auth_password_minimum_length: ['16'], allow_primary_cred_fallback: ['false'], limit_search_max_results: ['500'] } };
    assert(env.ShenaReports.isAccountPolicyGroup(g1), 'detects account_policy class');
    const eff = env.ShenaReports.computeEffectivePolicy([g1, g2]);
    assertEq(eff.credential_type_minimum, 'passkey', 'strictest credential_type_minimum wins');
    assertEq(eff.authsession_expiry, 3600, 'shortest authsession_expiry wins');
    assertEq(eff.privilege_expiry, 600, 'privilege_expiry inherited');
    assertEq(eff.auth_password_minimum_length, 16, 'longest min password length wins');
    assertEq(eff.allow_primary_cred_fallback, false, 'false overrides true for primary cred fallback');
    assertEq(eff.limit_search_max_results, 500, 'search limit captured');

    // Real Kanidm Account Policy endpoints (verified in libs/client/src/group.rs)
    await env.Api.enableGroupAccountPolicy('pol_strict');
    await env.Api.putGroupAttr('pol_strict', 'credential_type_minimum', ['passkey']);
    await env.Api.purgeGroupAttr('pol_strict', 'authsession_expiry');

    // Full Service Account endpoints (verified in libs/client/src/service_account.rs)
    await env.Api.getServiceAccountCredentialStatus('svc_ci');
    await env.Api.generateServiceAccountPassword('svc_ci');
    await env.Api.addServiceAccountSshKey('svc_ci', 'ci', 'ssh-ed25519 AAAA');
    await env.Api.deleteServiceAccountSshKey('svc_ci', 'ci');
    await env.Api.extendServiceAccountUnix('svc_ci', { gidnumber: 3001, shell: '/bin/sh' });
    await env.Api.serviceAccountIntoPerson('svc_ci');
    await env.Api.setServiceAccountAttr('svc_ci', 'mail', ['ci@example.test']);
    await env.Api.purgeServiceAccountAttr('svc_ci', 'mail');

    assertEq(reqs[0].url, 'https://idm.example.test/v1/group/pol_strict/_attr/class', 'enable account_policy URL');
    assertEq(reqs[0].body, '["account_policy"]', 'enable account_policy body');
    assertEq(reqs[1].url, 'https://idm.example.test/v1/group/pol_strict/_attr/credential_type_minimum', 'exact Kanidm attr name');
    assertEq(reqs[2].method, 'DELETE', 'reset policy attr uses DELETE');
    assertEq(reqs[3].url, 'https://idm.example.test/v1/service_account/svc_ci/_credential/_status', 'svc cred status URL');
    assertEq(reqs[4].url, 'https://idm.example.test/v1/service_account/svc_ci/_credential/_generate', 'svc cred generate URL');
    assertEq(reqs[5].url, 'https://idm.example.test/v1/service_account/svc_ci/_ssh_pubkeys', 'svc ssh add URL');
    assertEq(reqs[6].url, 'https://idm.example.test/v1/service_account/svc_ci/_ssh_pubkeys/ci', 'svc ssh del URL');
    assertEq(reqs[7].url, 'https://idm.example.test/v1/service_account/svc_ci/_unix', 'svc unix URL');
    assertEq(reqs[8].url, 'https://idm.example.test/v1/service_account/svc_ci/_into_person', 'svc into_person URL');

    // Console commands for account-policy & service-account
    await env.ShenaConsole.execute('kanidm group account-policy enable pol_strict');
    await env.ShenaConsole.execute('kanidm group account-policy password-minimum-length pol_strict 14');
    await env.ShenaConsole.execute('kanidm group account-policy reset-auth-expiry pol_strict');
    await env.ShenaConsole.execute('kanidm service-account credential generate svc_ci');
    await env.ShenaConsole.execute('kanidm service-account validity expire-at svc_ci clear');
    assert(reqs.length >= 16, 'console executed all policy & service-account commands');
  });

  await test('100% Kanidm v1.12.4 coverage: Features, Messages, App Passwords, RADIUS, Certs, POSIX PW, Verify, Join, Applinks', async () => {
    const reqs = [];
    const env = loadModules({
      location: { search: '?apiUrl=https://idm.example.test/v1', origin: 'https://idm.example.test', hash: '', pathname: '/', href: 'https://idm.example.test/' },
      fetch: async (url, init) => {
        reqs.push({ method: init.method, url, body: init.body });
        return { ok: true, status: 200, text: async () => '{}' };
      }
    });
    env.Store.setUser({
      name: 'admin',
      roles: ['system_admins', 'domain_admins', 'idm_radius_admins', 'idm_client_certificate_admins', 'idm_message_admins', 'idm_application_admins'],
      token: 'tok',
      authMethod: 'passkey'
    });
    assert(env.Store.canManageRadius(), 'radius role gate');
    assert(env.Store.canManageCerts(), 'certs role gate');
    assert(env.Store.canManageMessages(), 'messages role gate');
    assert(env.Store.canManageApplications(), 'applications role gate');

    await env.Api.listFeatures();
    await env.Api.setFeatureEnabled('account_signup', true);
    await env.Api.listMessages();
    await env.Api.resendMessage('msg-1');
    await env.Api.markMessageSent('msg-1');
    await env.Api.sendTestMessage('alice');
    await env.Api.sendCredentialResetEmail('alice', { ttl: 1800, email: 'alice@example.test' });
    await env.Api.listApplications();
    await env.Api.createApplication({ name: 'imap', displayname: 'IMAP', linkedGroupUuid: 'g-uuid', linkedGroupName: 'mail_users' });
    await env.Api.createPersonAppPassword('alice', 'app-uuid', 'thunderbird');
    await env.Api.deletePersonAppPassword('alice', 'pw-uuid');
    await env.Api.getPersonRadius('alice');
    await env.Api.regeneratePersonRadius('alice');
    await env.Api.deletePersonRadius('alice');
    await env.Api.listPersonCertificates('alice');
    await env.Api.addPersonCertificate('alice', '-----BEGIN CERTIFICATE-----');
    await env.Api.setPersonUnixPassword('alice', 'secret');
    await env.Api.deletePersonUnixPassword('alice');
    await env.Api.identifyUser('alice', { SubmitCode: { other_totp: 123456 } });
    await env.Api.setOauth2ClaimMapJoin('nextcloud', 'groups', 'csv');
    await env.Api.getSelfApplinks();
    await env.Api.finaliseSyncAccount('sync_1');

    assertEq(reqs[0].url, 'https://idm.example.test/scim/v1/Feature', 'SCIM Feature list at origin root');
    assertEq(reqs[1].url, 'https://idm.example.test/scim/v1/Feature/account_signup/_enable', 'SCIM Feature enable URL');
    assertEq(reqs[1].body, 'true', 'Feature enable sends JSON boolean');
    assertEq(reqs[3].url, 'https://idm.example.test/scim/v1/Message/msg-1/_resend', 'Message resend URL');
    assertEq(reqs[5].method, 'GET', 'send_test message uses GET per v1_scim.rs');
    assertEq(reqs[6].url, 'https://idm.example.test/v1/person/alice/_credential/_update_intent_send', 'email reset URL');
    assertIncludes(reqs[9].body, '"applicationUuid":"app-uuid"', 'App password uses camelCase applicationUuid');
    assertEq(reqs[16].url, 'https://idm.example.test/v1/person/alice/_unix/_credential', 'POSIX password PUT URL');
    assertEq(reqs[16].body, '{"value":"secret"}', 'POSIX password uses SingleStringRequest {value}');
    assertEq(reqs[18].url, 'https://idm.example.test/v1/person/alice/_identify_user', 'identify_user URL');
    assertEq(reqs[19].body, '"csv"', 'OAuth2 claim map join strategy');
    assertEq(reqs[20].url, 'https://idm.example.test/v1/self/_applinks', 'self applinks URL');
    assertEq(reqs[21].url, 'https://idm.example.test/v1/sync_account/sync_1/_finalise', 'sync finalise URL');
  });

  // ------------------------------------------------------------------
  await test('Two-domain proxy templates route SCIM requests to the API', () => {
    const read = file => fs.readFileSync(path.join(ROOT, 'deploy', file), 'utf8');
    const paths = read('Caddyfile.example').match(/^\s*@api path (.+)$/m)[1].split(/\s+/);
    const matcher = new RegExp(read('nginx/two-domain.conf.example').match(/^\s*location ~ (\S+)/m)[1]);
    for (const route of ['/scim/v1/Application', '/scim/v1/Message/_ready', '/v1/person', '/ui/login']) {
      assertEq(paths.some(p => p.endsWith('*') && route.startsWith(p.slice(0, -1))), true, route);
      assertEq(matcher.test(route), true, route);
    }
  });

  // DOM tests (jsdom)
  // ------------------------------------------------------------------
  let JSDOM = null;
  try {
    ({ JSDOM } = require('jsdom'));
  } catch (e) {
    console.log('\njsdom not installed — DOM suite skipped (run `npm install`).');
    for (const n of ['login screen', 'dashboard charts', 'nav real endpoints', 'settings gating',
      'users list + RBAC gating', 'groups list', 'profile', 'recycle bin', 'sessions UAT',
      'settings no-mock', 'XSS inert injection', 'bulk add-to-group', 'bulk expiry',
      'groups membership CSV import', 'reports page', 'reports pure helpers',
      'perf 5k directory', 'a11y shell landmarks', 'locale packs']) skip(n, 'jsdom missing');
  }

  if (JSDOM) {
    console.log('\nDOM tests (jsdom)\n-----------------');

    const fakePeople = [
      { attrs: { name: ['alice'], displayname: ['Alice Admin'], mail: ['alice@example.test'], uuid: ['u1'], memberof: ['idm_admins@idm.example.test'], passkeys: ['pk-a'] } },
      { attrs: { name: ['bob'], displayname: ['Bob Bystander'], mail: ['bob@example.test'], uuid: ['u2'], memberof: ['staff@idm.example.test'], account_expire: ['2020-01-01T00:00:00Z'] } },
      { attrs: { name: ['carol'], displayname: ['<img src=x onerror=window.__pwned=1>'], mail: ['carol@example.test'], uuid: ['u3'], account_valid_from: ['2999-01-01T00:00:00Z'] } },
      { attrs: { name: ['dave'], displayname: ['=cmd|/c calc'], mail: ['dave@example.test'], uuid: ['u4'] } }
    ];
    const fakeGroups = [
      { attrs: { name: ['idm_admins'], member: ['alice@idm.example.test'] } },
      { attrs: { name: ['staff'], description: ['Staff team group'], member: ['alice@idm.example.test', 'bob@idm.example.test', 'team@idm.example.test'], entry_managed_by: ['idm_access_control_admins@idm.example.test'] } },
      { attrs: { name: ['team'], member: ['carol@idm.example.test'] } }
    ];
    const fakeRecycled = [
      { attrs: { name: ['old-bob'], uuid: ['11111111-2222-3333-4444-555555555555'], class: ['person', 'account', 'recycled', 'object'] } },
      { attrs: { uuid: ['aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'], class: ['group', 'recycled', 'object'] } }
    ];
    const fakeUat = {
      session_id: 'sess-uuid-1', spn: 'alice@idm.example.test', displayname: 'Alice Admin',
      issued_at: '2026-08-01T10:00:00Z', expiry: '2026-08-01T14:00:00Z', purpose: 'ReadWrite'
    };
    const fakeClients = [
      { attrs: { name: ['nextcloud'], displayname: ['Nextcloud Files'], uuid: ['u-nc'],
        class: ['object', 'oauth2_resource_server', 'oauth2_resource_server_basic'],
        oauth2_rs_origin_landing: ['https://cloud.example.test/login'],
        oauth2_strict_redirect_uri: ['true'],
        oauth2_rs_origin: ['https://cloud.example.test/login'],
        oauth2_rs_scope_map: ['it-team: [openid, profile, email]'],
        oauth2_rs_claim_map: ['department: it-team: [engineering platform]'] } },
      { attrs: { name: ['wiki'], displayname: ['Wiki'], uuid: ['u-wk'],
        class: ['object', 'oauth2_resource_server'],
        oauth2_rs_origin_landing: ['https://wiki.example.test/'] } }
    ];
    const fakeSvcAccounts = [
      { attrs: { name: ['svc-ci'], displayname: ['CI Deployer'], entry_managed_by: ['svc-managers'], uuid: ['u-svc'] } }
    ];
    const fakeApiTokens = [
      { token_id: 'tok-1', label: 'ci', issued_at: 1700000000, expiry: null, purpose: 'readwrite' },
      { token_id: 'tok-2', label: 'poll', issued_at: 1700000001, expiry: 1893456000, purpose: 'readonly' }
    ];
    const fakeCredStatus = {
      creds: [
        { uuid: 'c1111111-2222-3333-4444-555555555555', type_: 'Password' },
        { uuid: 'c2222222-2222-3333-4444-555555555555', type_: { Passkey: ['MacBook Touch ID', 'YubiKey 5'] } },
        { uuid: 'c3333333-2222-3333-4444-555555555555', type_: { PasswordMfa: [['authenticator'], [], 3] } }
      ]
    };
    const calls = { revived: [], api: [], memberAdds: [], memberBulk: [], memberRemoves: [], personPatch: [], domainAttrs: [] };
    function makeFakeApi() {
      return {
        attr: (e, n) => (e && e.attrs && e.attrs[n] ? e.attrs[n][0] : undefined),
        attrs: (e, n) => (e && e.attrs && e.attrs[n] ? e.attrs[n] : []),
        accountStatus: (p) => (env.Api ? env.Api.accountStatus(p) : 'active'),
        accountActive: () => true,
        stats: async () => ({
          totalUsers: fakePeople.length, totalGroups: fakeGroups.length,
          activeUsers: 1, passkeyOnlyUsers: 0, people: fakePeople, groups: fakeGroups
        }),
        analytics: async () => ({
          membersPerGroup: fakeGroups.map((g) => ({ name: g.attrs.name[0], count: g.attrs.member.length })),
          passkeyUsers: 1, totalUsers: fakePeople.length, passkeyAdoption: 33
        }),
        listPeople: async () => fakePeople,
        listGroups: async () => fakeGroups,
        getPerson: async (n) => fakePeople.find((p) => p.attrs.name[0] === n),
        getGroup: async (n) => fakeGroups.find((g) => g.attrs.name[0] === n),
        // REAL shape of Kanidm 1.10 whoami: WhoamiResponse { youare: Entry }.
        getSelf: async () => ({ youare: fakePeople[0] }),
        listRecycled: async () => fakeRecycled,
        reviveRecycled: async (uuid) => { calls.revived.push(uuid); return {}; },
        getSelfUat: async () => fakeUat,
        createPerson: async (d) => d,
        updatePerson: async (n, d) => { calls.personPatch.push([n, d]); return {}; },
        deletePerson: async () => null,
        addGroupMember: async (g, m) => { calls.memberAdds.push([g, m]); return null; },
        addGroupMembers: async (g, ms) => { calls.memberBulk.push([g, ms]); return null; },
        removeGroupMembers: async (g, ms) => { calls.memberRemoves.push([g, ms]); return null; },
        removePersonFromGroup: async () => null,
        addPersonToGroup: async (p, g) => { calls.memberAdds.push([g, p]); return null; },
        resetPassword: async () => ({ token: 'it-token-123' }),
        getCredentialStatus: async () => fakeCredStatus,
        getDomainAttr: async () => null,
        putDomainAttr: async (a, v) => { calls.domainAttrs.push([a, v]); return {}; },
        removeGroupMember: async () => null,
        // v1.1: apps / service accounts / domain fixtures
        getDomain: async () => ({ attrs: { name: ['idm.example.test'], displayname: ['Example IdM'], domain_display_name: ['Example IdM'], domain_allow_account_recovery: ['false'] } }),
        listOauth2Clients: async () => fakeClients,
        getOauth2Client: async (n) => fakeClients.find((c) => c.attrs.name[0] === n),
        getOauth2BasicSecret: async () => 'BASIC-SECRET-123',
        setOauth2ScopeMap: async () => ({}),
        deleteOauth2ScopeMap: async () => null,
        setOauth2SupScopeMap: async () => ({}),
        deleteOauth2SupScopeMap: async () => null,
        setOauth2ClaimMap: async () => ({}),
        deleteOauth2ClaimMap: async () => null,
        createOauth2PublicClient: async () => ({}),
        createOauth2BasicClient: async () => ({}),
        updateOauth2Client: async () => ({}),
        deleteOauth2Client: async () => null,
        listServiceAccounts: async () => fakeSvcAccounts,
        getServiceAccount: async (n) => fakeSvcAccounts.find((s) => s.attrs.name[0] === n),
        createServiceAccount: async (d) => d,
        deleteServiceAccount: async () => null,
        listApiTokens: async () => fakeApiTokens,
        generateApiToken: async () => 'FULL-TOKEN-XYZ',
        deleteApiToken: async () => null
      };
    }

    function makeDom(userRoles) {
      const dom = new JSDOM(readFile('index.html'), {
        url: 'https://shenasa.example.test/admin/?apiUrl=https://idm.example.test/v1',
        runScripts: 'outside-only',
        pretendToBeVisual: true
      });
      const w = dom.window;
      w.HTMLElement.prototype.scrollIntoView = w.HTMLElement.prototype.scrollIntoView || function () {};
      if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
      for (const f of JS_FILES) w.eval(readFile(path.join('js', f)));
      w.Api = Object.assign({}, w.Api, makeFakeApi());
      if (userRoles) {
        w.Store.setUser({
          name: 'alice', display_name: 'Alice Admin', mail: 'alice@example.test',
          roles: userRoles, token: 'test-token', authMethod: 'sso'
        });
      } else {
        w.Store.clear();
      }
      return dom;
    }

    await test('Native roles, service outage, direct navigation and identity refresh', async () => {
      const dom = makeDom([]);
      const w = dom.window;
      try {
        await sleep(20);
        w.SHENASA_RBAC = true;
        const config = w.SHENASA_CONFIG;
        config.adminGroups = ['admins@local'];
        config.groupRoles = {
          'help@local': {role:'Desk', sections:['users']},
          'branch@local': {role:'Branch', sections:['groups', 'users']}
        };
        let groups = ['help@local', 'branch@local'];
        let probes = 0;
        w.Api._request = async (method, path) => {
          if (path === '/shenasa/me') { probes++; throw Error('offline'); }
          assert(path === '/self', 'identity from Kanidm');
          return {youare:{attrs:{memberof:groups}}};
        };
        const root = () => w.document.getElementById('view');
        w.history.replaceState(null, '', '#/settings');
        await w.App.route();
        assertIncludes(root().textContent, 'Desk', 'fallback retains roles');
        assert(w.document.querySelectorAll('.nav-list a[href="#/users"]').length === 1, 'deduped');
        assert(!w.document.querySelector('.nav-list a[href="#/settings"]'), 'blocked direct route');
        config.rbacMode = 'kanidm-native';
        groups = ['admins@other'];
        await w.App.route();
        assertIncludes(root().textContent, 'No role assigned', 'exact SPN');
        groups = ['admins@local'];
        w.Pages.settings = el => { el.textContent = 'Admin page'; };
        await w.App.route();
        assertIncludes(root().textContent, 'Admin page', 'native admin');
        assert(probes === 1, 'native mode skips service');
        groups = ['help@local'];
        w.history.replaceState(null, '', '#/users');
        w.Pages.users = el => { el.textContent = 'Kanidm users'; };
        await w.App.route();
        assertIncludes(root().textContent, 'Kanidm users', 'native route');
        config.rbacMode = 'access-service';
        w.Api._request = async () => ({admin:false, roles:[], allow:[]});
        await w.App.route();
        assertIncludes(root().textContent, 'No role assigned', 'valid denial respected');
      } finally { dom.window.close(); }
    });

    await test('Shenasa role validation, union and default denial', () => {
      const {resolve,validate}=require('../deploy/rbac/server');
      const rules=[{role:'Support',group:'help@local',allow:['users','reset']},
        {role:'Auditor',group:'audit@local',allow:['groups']}];
      assert(validate(rules),'valid rules');
      assert(!validate([...rules,rules[0]]),'reject duplicates');
      assert(!validate([{...rules[0],allow:['reset']}]),'require users');
      assert(!validate([{...rules[0],allow:['admin']}]),'fixed administrators');
      const access=(...memberof)=>resolve({youare:{attrs:{memberof}}},rules,['admin@local']);
      assertEq(access('help@other').allow.length,0,'full group name');
      assertEq(access('help@local','audit@local').allow.length,3,'union');
      assert(access('admin@local').admin,'administrator');
    });

    await test('Shenasa restricted routes and role manager', async () => {
      const dom=makeDom(['idm_admins']);
      const w=dom.window;
      await sleep(20);
      w.SHENASA_RBAC=true;
      w.history.replaceState(null,'','#/settings');
      w.ShenasaAccess.load=async()=>({admin:false,roles:['Help Desk'],allow:['users']});
      await w.App.route();
      assert(!w.document.querySelector('a[href="#/settings"]'),'no settings');
      assertIncludes(w.document.getElementById('view').textContent,'Help Desk','direct route denied');
      w.ShenasaAccess.load=async()=>({admin:true,roles:[],allow:[]});
      w.Api._request=async()=>({admins:['admin@local'],version:'0',rules:[]});
      w.Api.listGroups=async()=>[{attrs:{spn:['help@local']}}];
      w.history.replaceState(null,'','#/access');
      await w.App.route();
      assertIncludes(w.document.getElementById('view').textContent,'help@local','group picker');
      dom.window.close();
    });

    await test('Access editor selects exclusions and clears write permissions on a read-only downgrade', async () => {
      const dom=makeDom(['idm_admins']);
      const w=dom.window;
      await sleep(20);
      const root=w.document.getElementById('view');
      const uuid='11111111-2222-3333-4444-555555555555';
      let payload;
      w.Api.listGroups=async()=>[{attrs:{spn:['help@local']}}];
      w.Api.listPeople=async()=>[{attrs:{name:['sam'],uuid:[uuid]}}];
      w.Api._request=async(method,path,body)=>{
        if(method==='POST') payload=body;
        return {admins:['admin@local'],version:'1',rules:[{group:'help@local',role:'Support',allow:['users','reset']}]};
      };
      w.Ui.confirmDialog=(message,ok)=>ok();
      await w.ShenasaAccess.manage(root);
      root.querySelector('[data-edit]').click();
      const row=root.querySelector('[data-resource="users"]');
      const level=row.querySelector('[data-level]'),mode=row.querySelector('[data-mode]');
      assertEq(level.value,'custom','original grants');
      level.value='read';level.onchange();
      mode.value='except';mode.onchange();
      await row.querySelector('[data-choose]').onclick();
      w.document.querySelector('.access-picker input').click();
      w.document.querySelector('[data-apply]').click();
      root.querySelector('form').requestSubmit();
      assertEq(payload.rules[0].allow.join(','),'users','read only');
      assertEq(payload.rules[0].scope.users.mode,'except','excluded records');
      assertEq(payload.rules[0].scope.users.ids[0],uuid,'UUID selection');
      await sleep(30);
      dom.window.close();
    });

    await test('Policies review, assign and verify only explicit fields with policy permission', async () => {
      const dom = makeDom(['idm_account_policy_admins']);
      await sleep(20);
      const w = dom.window, root = w.document.createElement('div');
      w.document.body.appendChild(root);
      const src = {attrs:{name:['strict'],class:['account_policy'],authsession_expiry:['900']}};
      const dst = {attrs:{name:['team'],class:['group'],privilege_expiry:['300']}};
      const writes = [];
      w.Api.listGroups = async () => [src,dst];
      w.Api.getGroup = async name => name === 'strict' ? src : dst;
      w.Api.enableGroupAccountPolicy = async name => { writes.push(name); dst.attrs.class.push('account_policy'); };
      w.Api.putGroupAttr = async (name,key,value) => { writes.push(name + '/' + key); dst.attrs[key] = value; };
      let confirm;
      w.Ui.confirmDialog = (msg,fn) => { confirm = fn; };
      await w.Pages.policies(root, 'strict');
      assert(root.querySelector('[data-policy-target]'), root.textContent + ' ' + w.Store.canManageAccountPolicy());
      root.querySelector('[data-policy-target]').value = 'team';
      await root.querySelector('[data-policy-assign]').onclick();
      assertEq(writes.length,0,'requires confirmation');
      await confirm();
      assertEq(writes.join(','),'team,team/authsession_expiry','only explicit attributes copied');
      assertEq(w.location.hash,'#/policies/team','verified assignment');
      w.Store.canManageAccountPolicy = () => false;
      await w.Pages.policies(root,'strict');
      assert(!root.querySelector('[data-policy-assign],[data-grp-policy-save]'),'read only');
      dom.window.close();
    });

    await test('login screen: SSO + passkey buttons, no demo form, no language toggle', () => {
      const dom = makeDom(null);
      const w = dom.window;
      w.App.renderLogin();
      const login = w.document.getElementById('login-root');
      const ssoBtn = login.querySelector('[data-login-sso]');
      const pkBtn = login.querySelector('[data-login-passkey]');
      assert(ssoBtn, 'SSO button present');
      assertIncludes(ssoBtn.textContent, 'Sign in with SSO', 'SSO label');
      assert(pkBtn, 'passkey button present');
      assertIncludes(pkBtn.textContent, 'Sign in with passkey', 'passkey label');
      assert(!login.querySelector('input[type=password]'), 'no password form');
      assert(!login.querySelector('input[type=text][name=username]'), 'no local username form');
      assertNotIncludes(login.innerHTML.toLowerCase(), 'demo', 'no demo mode');
      assert(!login.querySelector('select'), 'no language/mock selector in login');
      const issuer = login.querySelector('.login-issuer code');
      assert(issuer, 'issuer shown');
      assertEq(issuer.textContent, 'https://idm.example.test', 'issuer is origin root (no /v1)');
      dom.window.close();
    });

    await test('login: passkey step asks for the account name', () => {
      const dom = makeDom(null);
      const w = dom.window;
      // The harness env has no WebAuthn, so enable it like a real browser.
      w.PublicKeyCredential = function () {};
      w.isSecureContext = true;
      w.App.renderLogin();
      const login = w.document.getElementById('login-root');
      const pkBtn = login.querySelector('[data-login-passkey]');
      assert(pkBtn && !pkBtn.disabled, 'passkey button enabled with WebAuthn present');
      pkBtn.click();
      const form = login.querySelector('[data-passkey-form]');
      assert(form, 'username step appears after clicking passkey');
      const input = form.querySelector('#login-pk-username');
      assert(input, 'account-name input rendered');
      assert(!login.querySelector('[data-login-sso]'), 'SSO button swapped out during passkey step');
      const back = form.querySelector('[data-passkey-back]');
      assert(back, 'back button present');
      back.click();
      assert(login.querySelector('[data-login-sso]'), 'back returns to SSO/passkey buttons');
      assert(login.querySelector('[data-login-passkey]'), 'passkey button restored');
      dom.window.close();
    });

    await test('shell becomes visible after sign-in (no white page)', async () => {
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      w.location.hash = '#/dashboard';
      w.App.route();
      await sleep(20);
      const app = w.document.getElementById('app-root');
      const login = w.document.getElementById('login-root');
      assert(app.innerHTML.length > 100, 'shell rendered');
      assert(!app.classList.contains('hidden'), 'app-root must NOT stay hidden after sign-in');
      assert(login.classList.contains('hidden'), 'login-root hidden while signed in');
      // Session write-scope chip: interactive session = read-only, so the
      // unlock button is visible in the top bar...
      const chip = w.document.querySelector('[data-scope-chip]');
      assert(chip, 'scope chip rendered in top bar');
      assertIncludes(chip.textContent, 'Unlock write access', 'read-only chip offers step-up');
      // ...and after a simulated step-up grant it flips to the r/w state.
      w.Store.setWriteExpiry(Math.floor(Date.now() / 1000) + 600);
      w.App.route();
      await sleep(20);
      const chip2 = w.document.querySelector('[data-scope-chip]');
      assertIncludes(chip2.textContent, 'Writes until', 'r/w chip shows the window end');
      assert(!w.document.querySelector('[data-stepup]'), 'no unlock button while writable');
      dom.window.close();
    });

    await test('dashboard: stat cards and SVG charts render', async () => {
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      w.location.hash = '#/dashboard';
      w.App.route();
      await sleep(20);
      const view = w.document.getElementById('view');
      assertEq(view.querySelectorAll('.stat-card').length, 5, 'five stat cards (4 stats + domain card from GET /v1/domain)');
      assert(view.querySelectorAll('.chart svg').length >= 3, 'pie + bars + ring charts');
      assertIncludes(view.innerHTML, 'Your roles', 'roles card');
      assertIncludes(view.innerHTML, 'idm_admins', 'role chip');
      // Audit is documented as server-log-only (Kanidm 1.10 has no audit API)
      assertIncludes(view.innerHTML, 'Audit logs', 'audit-logs info card');
      assertIncludes(view.innerHTML, 'docker logs', 'points to the server log');
      dom.window.close();
    });

    await test('nav: only pages with real server endpoints (audit/invitations gone)', async () => {
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      w.location.hash = '#/dashboard';
      w.App.route();
      await sleep(20);
      const nav = w.document.querySelector('nav.sidebar');
      assertNotIncludes(nav.innerHTML, '#/audit', 'no audit nav item (no REST endpoint exists)');
      assertNotIncludes(nav.innerHTML, '#/invites', 'no invitations nav item');
      assertNotIncludes(nav.innerHTML, '#/recycle', 'recycle hidden for idm_admins (needs idm_recycle_bin_admins)');
      assertIncludes(nav.innerHTML, '#/settings', 'settings listed for a signed-in admin');
      dom.window.close();
    });

    await test('settings: requires sign-in (no pre-login access or edits)', async () => {
      const dom = makeDom(null); // NOT signed in
      const w = dom.window;
      w.location.hash = '#/settings';
      w.App.route();
      await sleep(20);
      const app = w.document.getElementById('app-root');
      const login = w.document.getElementById('login-root');
      assert(!app.querySelector('[name=apiUrl]'), 'settings form NOT rendered when signed out');
      assert(!login.classList.contains('hidden'), 'login page shown instead');
      assert(!app.innerHTML || app.classList.contains('hidden'), 'app shell stays hidden');
      dom.window.close();
    });

    await test('recycle bin: lists recycled entries, revives by uuid (real endpoints)', async () => {
      calls.revived = [];
      const dom = makeDom(['idm_recycle_bin_admins']);
      const w = dom.window;
      w.location.hash = '#/recycle';
      w.App.route();
      await sleep(20);
      const view = w.document.getElementById('view');
      assertEq(view.querySelectorAll('tbody tr').length, 2, 'two recycled rows');
      assertIncludes(view.innerHTML, 'old-bob', 'recycled person name');
      assertIncludes(view.innerHTML, 'idm_recycle_bin_admins', 'rights note shown');
      // Retention note: 7 days per Kanidm 1.10's RECYCLEBIN_MAX_AGE (7*86400
      // in server/lib/src/constants/mod.rs); no manual purge endpoint exists.
      assertIncludes(view.innerHTML, '7 days', '7-day retention documented');
      assertNotIncludes(view.innerHTML, 'data-recycle-purge', 'no dead purge button (no such endpoint in 1.10)');
      const btn = view.querySelector('[data-recycle-revive]');
      assert(btn, 'revive button for a recycle-bin admin');
      btn.click();
      await sleep(20);
      const ok = w.document.querySelector('.modal .btn-primary, .modal .btn-danger');
      assert(ok, 'confirm dialog shown');
      ok.click();
      await sleep(20);
      assertEq(calls.revived.length, 1, 'revive called');
      assertEq(calls.revived[0], '11111111-2222-3333-4444-555555555555', 'revive sends the entry uuid');
      // idm_admins alone must NOT see revive controls
      const dom2 = makeDom(['idm_admins']);
      const w2 = dom2.window;
      w2.location.hash = '#/recycle';
      w2.App.route();
      await sleep(20);
      assert(!w2.document.querySelector('[data-recycle-revive]'), 'revive hidden without idm_recycle_bin_admins');
      dom.window.close();
      dom2.window.close();
    });

    await test('sessions: shows the real current-session UAT', async () => {
      const dom = makeDom([]);
      const w = dom.window;
      w.Store.setUser({ name: 'alice', display_name: 'Alice Admin', roles: [], token: 't', authMethod: 'sso' });
      w.location.hash = '#/sessions';
      w.App.route();
      await sleep(20);
      const view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'alice@idm.example.test', 'UAT spn shown');
      assertIncludes(view.innerHTML, 'sess-uuid-1', 'session id shown');
      assertIncludes(view.innerHTML, 'ReadWrite', 'purpose badge');
      assertIncludes(view.innerHTML, '2026-08-01', 'issued time rendered');
      assert(!view.querySelector('[data-session-revoke]'), 'no made-up revoke buttons');
      dom.window.close();
    });

    await test('groups 403: toast names the Kanidm permission tiers (high-privilege rule)', async () => {
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      // Active write window => a 403 is genuinely role-tier related; the
      // read-only-session hint (which takes precedence otherwise) is off.
      w.Store.setWriteExpiry(Math.floor(Date.now() / 1000) + 600);
      w.Ui.handleError({ status: 403, message: 'HTTP 403' }, 'groups');
      await sleep(5);
      const toast = w.document.querySelector('.toast, [class*=toast]');
      assert(toast, 'toast rendered');
      assertIncludes(toast.textContent, 'ordinary groups', 'tier rule explained');
      assertIncludes(toast.textContent, 'idm_access_control_admins', 'system tier named');
      // Read-only session + write 403 => step-up guidance instead of tiers.
      w.Store.setWriteExpiry(0);
      w.Ui.handleError({ status: 403, message: 'HTTP 403' }, 'groups');
      await sleep(5);
      const msgs = w.document.querySelectorAll('.toast-msg');
      const last = msgs[msgs.length - 1];
      assert(last, 'second toast rendered');
      assertIncludes(last.textContent, 'read-only', 'read-only session flagged as the real cause');
      assertIncludes(last.textContent, 'Unlock write access', 'points at the step-up action');
      dom.window.close();
    });

    await test('users list: renders rows, RBAC gating, PII gating', async () => {
      // admin sees everything (people management needs idm_people_admins,
      // NOT idm_admins — Kanidm 1.10 builtin ACPs)
      let dom = makeDom(['idm_people_admins']);
      let w = dom.window;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(20);
      let view = w.document.getElementById('view');
      assertEq(view.querySelectorAll('tbody tr').length, 4, 'four user rows');
      assert(view.querySelector('[data-users-new]'), 'New user button for idm_people_admins');
      assertIncludes(view.innerHTML, 'alice@example.test', 'PII mail visible to admin');
      assert(view.querySelector('[data-user-delete]'), 'delete button gated ON');
      assertIncludes(view.innerHTML, 'Expired', 'status badge computed');
      assertIncludes(view.innerHTML, 'Not yet valid', 'future valid_from badge');

      // CSV export is formula-injection safe: the "=cmd|/c calc" display
      // name must be escaped with a leading apostrophe, not exported raw.
      let downloaded = null;
      const origDownload = w.Ui.download;
      w.Ui.download = (name, content) => { downloaded = { name, content }; };
      view.querySelector('[data-users-export-csv]').click();
      w.Ui.download = origDownload;
      assert(downloaded, 'export triggered');
      assertIncludes(downloaded.content, "'=cmd|/c calc", 'formula cell neutralised with apostrophe');
      dom.window.close();

      // plain user: no management buttons, PII hidden
      dom = makeDom(['staff']);
      w = dom.window;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(20);
      view = w.document.getElementById('view');
      assert(!view.querySelector('[data-users-new]'), 'New user button hidden without roles');
      assert(!view.querySelector('[data-user-delete]'), 'delete hidden without roles');
      assertNotIncludes(view.innerHTML, 'alice@example.test', 'PII hidden without role');
      assertIncludes(view.innerHTML, 'Restricted', 'PII placeholder shown');
      dom.window.close();
    });

    await test('groups list + detail: rows, members, capabilities, managed-by', async () => {
      const dom = makeDom(['idm_group_admins']);
      const w = dom.window;
      w.location.hash = '#/groups';
      w.App.route();
      await sleep(20);
      let view = w.document.getElementById('view');
      assertEq(view.querySelectorAll('tbody tr').length, 3, 'three group rows');
      assertIncludes(view.innerHTML, 'idm_access_control_admins', 'managed-by shown');
      // Built-in roles get an annotated capability; custom groups show
      // their server-side description instead.
      assertIncludes(view.innerHTML, 'Changes membership of the built-in', 'idm_admins capability annotated');
      assertIncludes(view.innerHTML, 'Staff team group', 'custom group description shown');
      w.location.hash = '#/groups/staff';
      w.App.route();
      await sleep(20);
      view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'Group: staff', 'group detail title');
      assertIncludes(view.innerHTML, 'Description', 'description row on detail');
      assertIncludes(view.innerHTML, 'Staff team group', 'description value on detail');
      assert(view.querySelectorAll('[data-member-remove]').length >= 2, 'member remove buttons');
      assertIncludes(view.innerHTML, 'team', 'nested group chip');
      dom.window.close();
    });

    await test('profile: identity, auth method, role-gated email edit', async () => {
      let dom = makeDom([]);
      let w = dom.window;
      w.Store.setUser({ name: 'alice', display_name: 'Alice Admin', mail: 'alice@example.test', roles: [], token: 't', authMethod: 'sso' });
      w.location.hash = '#/profile';
      w.App.route();
      await sleep(20);
      let view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'alice', 'username');
      assertIncludes(view.innerHTML, 'sso', 'auth method badge');
      assert(!view.querySelector('[data-edit-mail]'), 'email edit hidden without idm_people_self_mail_write');
      assertIncludes(view.textContent, 'idm_people_self_mail_write', 'gating note shown');
      assert(view.querySelector('[data-register-own-passkey]'), 'register passkey button');
      dom.window.close();

      dom = makeDom([]);
      w = dom.window;
      w.Store.setUser({ name: 'alice', display_name: 'Alice Admin', mail: 'a@e.t', roles: ['idm_people_self_mail_write'], token: 't', authMethod: 'passkey' });
      w.location.hash = '#/profile';
      w.App.route();
      await sleep(20);
      view = w.document.getElementById('view');
      assert(view.querySelector('[data-edit-mail]'), 'email edit shown with idm_people_self_mail_write');
      dom.window.close();
    });

    await test('nav + gating: Apps/Service-accounts items only with their roles', async () => {
      const dom = makeDom(['idm_oauth2_admins', 'idm_service_account_admins']);
      const w = dom.window;
      w.location.hash = '#/dashboard';
      w.App.route();
      await sleep(20);
      const links = [...w.document.querySelectorAll('.nav-link')].map((a) => a.getAttribute('href'));
      assert(links.indexOf('#/apps') >= 0, 'Apps visible for idm_oauth2_admins');
      assert(links.indexOf('#/svcaccounts') >= 0, 'Service accounts visible for role');
      dom.window.close();
      const dom2 = makeDom(['idm_people_admins']);
      const w2 = dom2.window;
      w2.location.hash = '#/dashboard';
      w2.App.route();
      await sleep(20);
      const links2 = [...w2.document.querySelectorAll('.nav-link')].map((a) => a.getAttribute('href'));
      assert(links2.indexOf('#/apps') < 0, 'Apps hidden without idm_oauth2_admins');
      assert(links2.indexOf('#/svcaccounts') < 0, 'Service accounts hidden without role');
      dom2.window.close();
    });

    await test('apps: list renders clients with type badges; detail shows maps + secret + strict toggle', async () => {
      const dom = makeDom(['idm_oauth2_admins']);
      const w = dom.window;
      w.location.hash = '#/apps';
      w.App.route();
      await sleep(30);
      const view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'nextcloud', 'client row rendered');
      assertIncludes(view.innerHTML, 'basic (secret)', 'basic badge for nextcloud (class/attr derived)');
      assertIncludes(view.innerHTML, 'public (PKCE)', 'public badge for wiki');
      // detail: renderShell replaces #view on each route — re-query after
      // navigating, a stale element would still show the LIST page.
      w.location.hash = '#/apps/nextcloud';
      w.App.route();
      await sleep(30);
      const view2 = w.document.getElementById('view');
      assertIncludes(view2.innerHTML, 'App:', 'detail page rendered');
      assertIncludes(view2.innerHTML, 'https://cloud.example.test/login', 'landing shown');
      assert(view2.querySelector('[data-strict]'), 'strict toggle present');
      assertEq(view2.querySelector('[data-strict]').checked, true, 'strict on per server value');
      assert(view2.querySelector('[data-reveal-secret]'), 'reveal-secret only for basic clients');
      assertIncludes(view2.innerHTML, 'it-team', 'scope map group parsed from text form');
      assertIncludes(view2.innerHTML, 'openid, profile, email'.split(',')[0], 'scope map scopes shown');
      assertIncludes(view2.innerHTML, 'department', 'claim map claim parsed (two-key form)');
      assertIncludes(view2.innerHTML, 'engineering platform', 'claim values shown');
      assert(view2.querySelector('[data-map-del="scope:0"]'), 'parsed scope row actionable');
      assert(view2.querySelector('[data-map-del="claim:0"]'), 'parsed claim row actionable');
      // origins list + strict toggle are real PATCH-backed controls:
      assert(view2.querySelector('[data-origin-add]'), 'add redirect URI control');
      dom.window.close();
    });

    await test('apps: public client detail has NO secret button (not a fake control)', async () => {
      const dom = makeDom(['idm_oauth2_admins']);
      const w = dom.window;
      w.location.hash = '#/apps/wiki';
      w.App.route();
      await sleep(30);
      const view = w.document.getElementById('view');
      assert(!view.querySelector('[data-reveal-secret]'), 'no secret reveal for public client');
      assertIncludes(view.innerHTML, 'no secret by design', 'explanation shown instead');
      dom.window.close();
    });

    await test('apps/svc denied views without roles (deep link safe)', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      w.location.hash = '#/apps';
      w.App.route();
      await sleep(20);
      assertIncludes(w.document.getElementById('view').innerHTML, 'idm_oauth2_admins', 'apps deep link names required role');
      w.location.hash = '#/svcaccounts';
      w.App.route();
      await sleep(20);
      assertIncludes(w.document.getElementById('view').innerHTML, 'idm_service_account_admins', 'svc deep link names required role');
      dom.window.close();
    });

    await test('service accounts: list, token table with ro/rw badges, issue modal shows token ONCE with QR', async () => {
      const dom = makeDom(['idm_service_account_admins']);
      const w = dom.window;
      w.location.hash = '#/svcaccounts/svc-ci';
      w.App.route();
      await sleep(30);
      const view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'svc-ci', 'account shown');
      assertIncludes(view.innerHTML, 'svc-managers', 'managed-by shown');
      assertIncludes(view.innerHTML, 'read-write', 'rw badge for tok-1 (purpose readwrite)');
      assertIncludes(view.innerHTML, 'read-only', 'ro badge for tok-2');
      assertIncludes(view.innerHTML, 'never', 'null expiry renders as never');
      assert(view.querySelector('[data-token-del^="tok-1"]'), 'delete token wired by token_id');
      // open the issue dialog and submit:
      view.querySelector('[data-token-new]').click();
      await sleep(10);
      const overlay = w.document.querySelector('.modal-overlay');
      assert(overlay, 'issue dialog opened');
      assertIncludes(overlay.textContent, 'Read-write', 'read-write checkbox labelled in words, not leftover JS concat');
      assertIncludes(overlay.textContent, 'read-only', 'default scope explained');
      assertIncludes(overlay.textContent, 'Shorter token string', 'compact checkbox labelled in words');
      assertNotIncludes(overlay.textContent, "esc(t(", 'template-literal concat bug must not leak into the dialog');
      overlay.querySelector('[name=label]').value = 'ci-deploy';
      overlay.querySelector('[name=readWrite]').checked = true;
      overlay.querySelector('[data-submit]').click();
      await sleep(30);
      const modal2 = w.document.querySelector('.modal-overlay .modal-body');
      assert(modal2 && modal2.textContent.indexOf('FULL-TOKEN-XYZ') >= 0, 'full token shown exactly once post-issue');
      assertIncludes(modal2.innerHTML, 'only time', 'one-time warning copy');
      assert(modal2.querySelector('.qr-box svg'), 'QR for the token rendered');
      dom.window.close();
    });

    await test('dashboard: domain stat card renders from GET /v1/domain (tolerant)', async () => {
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      w.location.hash = '#/dashboard';
      w.App.route();
      await sleep(30);
      assertIncludes(w.document.getElementById('view').innerHTML, 'Example IdM', 'domain display name in stat card');
      dom.window.close();
    });

    await test('settings: domain editor gated to domain_admins, verified PUT bodies', async () => {
      // idm_acp_domain_admin receiver = UUID_DOMAIN_ADMINS (dl14/dl15) —
      // idm_admins is NOT nested into it (its members are system_admins).
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      w.location.hash = '#/settings';
      w.App.route();
      await sleep(30);
      assert(!w.document.querySelector('[data-domain-form]'),
        'idm_admins sees NO domain editor');
      const dom2 = makeDom(['domain_admins']);
      const w2 = dom2.window;
      w2.location.hash = '#/settings';
      w2.App.route();
      await sleep(30);
      const form = w2.document.querySelector('[data-domain-form]');
      assert(form, 'domain editor renders for domain_admins');
      calls.domainAttrs.length = 0;
      form.querySelector('[name=domainDisplayName]').value = 'Renamed IdM';
      form.querySelector('[data-allow-recovery]').checked = true;
      w2.document.querySelector('[data-domain-save]').click();
      await sleep(30);
      assertEq(calls.domainAttrs.length, 2, 'two attr PUTs (name + toggle)');
      assertEq(calls.domainAttrs[0][0], 'domain_display_name', 'display-name attr');
      assertEq(calls.domainAttrs[0][1][0], 'Renamed IdM', 'display-name bare-array value');
      assertEq(calls.domainAttrs[1][0], 'domain_allow_account_recovery', 'recovery attr');
      assertEq(calls.domainAttrs[1][1][0], 'true', 'boolean serialized as "true" string');
    });

    await test('user detail: credential status card — types, labels, empty, 403-resilient', async () => {
      const dom = makeDom(['idm_admins']);
      const w = dom.window;
      w.location.hash = '#/users/alice';
      w.App.route();
      await sleep(40);
      let view = w.document.getElementById('view');
      const rows = view.querySelectorAll('[data-cred-row]');
      assertEq(rows.length, 3, 'credential rows rendered');
      assertIncludes(view.innerHTML, 'MacBook Touch ID', 'passkey labels listed');
      assertIncludes(view.innerHTML, '3 backup code', 'backup-code count');
      assertIncludes(view.innerHTML, 'c1111111', 'credential UUID shown');
      // Empty (server-side NoMatchingAttributes → 200 {creds:[]}) → honest state
      w.Api.getCredentialStatus = async () => ({ creds: [] });
      await w.Pages.userDetail(w.document.getElementById('view'), 'alice');
      view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'No credentials set', 'empty credential state');
      // 403 (no credential-reset ACP) → restricted note, page stays alive
      w.Api.getCredentialStatus = async () => { const e = new Error('Forbidden'); e.status = 403; throw e; };
      await w.Pages.userDetail(w.document.getElementById('view'), 'alice');
      view = w.document.getElementById('view');
      assertIncludes(view.innerHTML, 'service-desk', 'restricted note names the needed roles');
    });

    await test('onboarding wizard: person → baseline groups → QR link', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      calls.memberAdds.length = 0;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(30);
      const btn = w.document.querySelector('[data-users-onboard]');
      assert(btn, 'onboard wizard button for people managers');
      btn.click();
      await sleep(10);
      const step = () => w.document.querySelector('[data-onboard-step]');
      step().querySelector('[name=name]').value = 'newbie';
      step().querySelector('[name=displayname]').value = 'New Bie';
      step().querySelector('[name=mail]').value = 'n@example.test';
      w.document.querySelector('[data-onboard-foot] [data-onboard-next]').click();
      await sleep(30);
      const gboxes = step().querySelectorAll('[data-onboard-group]');
      assert(gboxes.length >= 2, 'baseline group choices rendered');
      const gvals = [...gboxes].map((g) => g.value);
      assert(!gvals.some((v) => v.indexOf('idm_') === 0), 'idm_* role groups excluded from onboarding');
      gboxes[0].checked = true;
      w.document.querySelector('[data-onboard-foot] [data-onboard-next]').click();
      await sleep(40);
      assertEq(calls.memberAdds.length, 1, 'one membership grant POSTed');
      assertEq(calls.memberAdds[0][1], 'newbie', 'grant targets the new person');
      const code = step().querySelector('code.break-all');
      assert(code, 'first-sign-in link shown');
      assertIncludes(code.textContent, '/ui/reset?token=it-token-123', 'intent link carries the token');
      assert(step().querySelector('.qr-box svg'), 'QR hand-off rendered');
    });

    await test('bulk: add-to-group dry-run computes adds/skips, applies in ONE call', async () => {
      const dom = makeDom(['idm_people_admins', 'idm_group_admins']);
      const w = dom.window;
      calls.memberBulk.length = 0;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(30);
      const view = w.document.getElementById('view');
      const boxes = [...view.querySelectorAll('[data-user-select]')];
      assertEq(boxes.length, 4, 'one checkbox per filtered row');
      for (const b of boxes) {
        if (['alice', 'bob', 'carol'].includes(b.getAttribute('data-user-select'))) b.click();
      }
      const bar = view.querySelector('[data-bulkbar]');
      assert(bar && !bar.hidden, 'bulk bar visible after selection');
      assertIncludes(bar.querySelector('[data-bulk-count]').textContent, '3', 'count shows 3 selected');
      view.querySelector('[data-bulk-add-group]').click();
      await sleep(10);
      const modal = w.document.querySelector('[aria-modal="true"]');
      assert(modal, 'bulk modal opened');
      // idm_* role groups must NOT be bulk-assignable (deliberate-only).
      const opts = [...modal.querySelectorAll('[name=bulkGroup] option')].map((o) => o.value);
      assert(opts.indexOf('staff') >= 0, 'custom group assignable');
      assert(opts.indexOf('idm_admins') < 0, 'idm_* role groups excluded from bulk add');
      modal.querySelector('[name=bulkGroup]').value = 'staff';
      modal.querySelector('[data-dry]').click();
      await sleep(20);
      const report = modal.querySelector('[data-bulk-report]');
      // staff members: alice, bob (+nested team) → only carol is an add.
      assertIncludes(report.textContent, 'carol', 'dry-run marks carol as add');
      assertIncludes(report.textContent, 'alice', 'dry-run lists alice as skip');
      const apply = modal.querySelector('[data-apply]');
      assert(!apply.disabled, 'apply enabled after a positive dry-run');
      apply.click();
      await sleep(40);
      assertEq(calls.memberBulk.length, 1, 'exactly ONE batched membership POST');
      assertEq(calls.memberBulk[0][0], 'staff', 'batch targets the chosen group');
      assertEq(JSON.stringify(calls.memberBulk[0][1]), JSON.stringify(['carol']), 'only effective adds posted');
      assert(!w.document.querySelector('[aria-modal="true"]'), 'modal closed after apply');
    });

    await test('bulk: set + clear expiry (purge-array PATCH semantics)', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      calls.personPatch.length = 0;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(30);
      const view = w.document.getElementById('view');
      const pick = (names) => {
        for (const b of [...view.querySelectorAll('[data-user-select]')]) {
          if (names.includes(b.getAttribute('data-user-select'))) b.click();
        }
      };
      pick(['bob', 'dave']);
      view.querySelector('[data-bulk-expiry]').click();
      await sleep(10);
      let modal = w.document.querySelector('[aria-modal="true"]');
      modal.querySelector('[name=bulkExpire]').value = '2030-05-02';
      modal.querySelector('[data-dry]').click();
      const apply = modal.querySelector('[data-apply]');
      assert(!apply.disabled, 'both rows change → apply enabled');
      apply.click();
      await sleep(40);
      assertEq(calls.personPatch.length, 2, 'one PATCH per changed user');
      const bobPatch = calls.personPatch.find((p) => p[0] === 'bob');
      assertEq(bobPatch[1].expire, '2030-05-02T00:00:00Z', 'RFC3339 start-of-day (matches the person form)');
      // Now CLEAR: bob gets the purge form (empty array), dave is unchanged (no expiry).
      await sleep(20);
      const freshBoxes = [...view.querySelectorAll('[data-user-select]')];
      for (const b of freshBoxes) if (['bob', 'dave'].includes(b.getAttribute('data-user-select'))) b.click();
      view.querySelector('[data-bulk-expiry]').click();
      await sleep(10);
      modal = w.document.querySelector('[aria-modal="true"]');
      modal.querySelector('[data-exp-clear]').click();
      assert(modal.querySelector('[name=bulkExpire]').disabled, 'date input disabled in clear mode');
      modal.querySelector('[data-dry]').click();
      modal.querySelector('[data-apply]').click();
      await sleep(40);
      const last = calls.personPatch[calls.personPatch.length - 1];
      assertEq(last[0], 'bob', 'only bob needed a change');
      assert(Array.isArray(last[1].expire) && last[1].expire.length === 0,
        'clear = EMPTY ARRAY (purge-then-present: ModifyList::from_patch)');
      assertEq(calls.personPatch.length, 3, 'dave (no current expiry) correctly skipped as unchanged');
    });

    await test('groups: membership CSV dry-run verdicts + batched apply', async () => {
      const dom = makeDom(['idm_group_admins']);
      const w = dom.window;
      calls.memberBulk.length = 0; calls.memberRemoves.length = 0;
      w.location.hash = '#/groups';
      w.App.route();
      await sleep(30);
      const view = w.document.getElementById('view');
      view.querySelector('[data-groups-import-members]').click();
      await sleep(10);
      const modal = w.document.querySelector('[aria-modal="true"]');
      const fi = modal.querySelector('input[type=file]');
      const csv = [
        'group,member,action',
        'staff,alice,add',      // already member → skip
        'staff,carol,add',      // effective add
        'staff,bob,remove',     // effective remove
        'team,carol,remove',    // effective remove
        'ghost,alice,add',      // unknown group → conflict
        'staff,ghosty,add',     // unknown member → conflict
        'staff,dave,sideways'   // bad action → conflict
      ].join('\n');
      const file = new w.File([csv], 'members.csv', { type: 'text/csv' });
      Object.defineProperty(fi, 'files', { value: [file], configurable: true });
      fi.dispatchEvent(new w.Event('change', { bubbles: true }));
      await sleep(30);
      const dry = modal.querySelector('[data-dry]');
      assert(!dry.disabled, 'dry-run enabled once a file is parsed');
      dry.click();
      await sleep(40);
      const preview = modal.querySelector('.modal') || modal;
      const txt = modal.textContent;
      assertIncludes(txt, '1 add(s)', 'one effective add');
      assertIncludes(txt, '2 remove(s)', 'two effective removes');
      assertIncludes(txt, '1 no-op(s)', 'one no-op');
      assertIncludes(txt, '3 conflict(s)', 'three conflicts');
      assertIncludes(txt, 'unknown group', 'conflict reasons shown');
      const apply = modal.querySelector('[data-apply]');
      assert(!apply.disabled, 'apply enabled (effective changes exist)');
      apply.click();
      await sleep(40);
      assertEq(calls.memberBulk.length, 1, 'adds batched: one POST');
      assertEq(JSON.stringify(calls.memberBulk[0]), JSON.stringify(['staff', ['carol']]), 'staff add batch');
      assertEq(calls.memberRemoves.length, 2, 'removes batched per group');
      assertEq(JSON.stringify(calls.memberRemoves[0]), JSON.stringify(['staff', ['bob']]), 'staff remove batch');
      assertEq(JSON.stringify(calls.memberRemoves[1]), JSON.stringify(['team', ['carol']]), 'team remove batch');
      if (preview) {} // (placeholder keeps the modal var used)
    });

    await test('reports: expiring-soon + passkey adoption per group', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      w.location.hash = '#/reports';
      w.App.route();
      await sleep(60);
      const view = w.document.getElementById('view');
      // Expiring report: bob expired 2020-01-01; nobody else has an expiry.
      view.querySelector('[data-exp-run]').click();
      await sleep(40);
      const expOut = view.querySelector('[data-exp-out]');
      assertIncludes(expOut.textContent, 'bob', 'expired account listed');
      assertIncludes(expOut.textContent, 'expired', 'negative days shown as expired chip');
      assertNotIncludes(expOut.textContent, 'alice', 'accounts without expiry excluded');
      assert(!view.querySelector('[data-exp-csv]').disabled, 'CSV export enabled with rows');
      // Passkey report over staff (alice, bob = persons; team = nested group).
      const pkSel = view.querySelector('[data-pk-group]');
      assert(pkSel, 'group selector rendered');
      const values = [...pkSel.querySelectorAll('option')].map((o) => o.value);
      assert(values.includes('staff'), 'groups loaded into the selector');
      pkSel.value = 'staff';
      view.querySelector('[data-pk-run]').click();
      await sleep(80);
      const pkOut = view.querySelector('[data-pk-out]');
      assertIncludes(pkOut.textContent, 'Passkey + other: 2', 'both staff members classified from real cred status');
      assertIncludes(pkOut.textContent, 'nested groups', 'non-person member reported as skipped');
      assertIncludes(pkOut.textContent, 'alice', 'per-member table lists alice');
    });

    await test('reports: pure helpers — parse, diff, credClass, CSV import plan', () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      // parse + diff
      const oldE = w.ShenaReports.parseGroupExport(JSON.stringify({
        groups: [{ name: 'staff', members: ['alice', 'bob'] }, { name: 'gone', members: ['x'] }]
      }), 'old.json');
      const newE = w.ShenaReports.parseGroupExport(
        '[{"name":"staff","members":["alice","carol"]},{"name":"newg","members":[]}]', 'new.json');
      const rows = w.ShenaReports.diffGroupExports(oldE, newE);
      assertEq(rows.length, 3, 'three groups differ');
      const staff = rows.find((r) => r.group === 'staff');
      assertEq(JSON.stringify(staff.added), JSON.stringify(['carol']), 'added computed');
      assertEq(JSON.stringify(staff.removed), JSON.stringify(['bob']), 'removed computed');
      assertEq(staff.note, '', 'no note when present on both sides');
      assertEq(rows.find((r) => r.group === 'gone').note, 'reports.diff.groupOnlyOld', 'only-in-older noted');
      assertEq(rows.find((r) => r.group === 'newg').note, 'reports.diff.groupOnlyNew', 'only-in-newer noted');
      let bad = false;
      try { w.ShenaReports.parseGroupExport('{"hello":1}', 'x.json'); } catch (e) { bad = true; }
      assert(bad, 'non-export JSON rejected');
      // credClass (serde extern-tagged enum, exact shapes)
      const cc = w.ShenaReports.credClass;
      assertEq(cc({ creds: [] }), 'none', 'no creds → none');
      assertEq(cc({ creds: [{ type_: 'Password' }] }), 'noPasskey', 'password only');
      assertEq(cc({ creds: [{ type_: { Passkey: ['a'] } }] }), 'passkeyOnly', 'passkey object form');
      assertEq(cc({ creds: [{ type_: 'Passkey' }] }), 'passkeyOnly', 'passkey unit form');
      assertEq(cc({ creds: [{ type_: 'Password' }, { type_: { Passkey: ['k'] } }] }), 'withPasskey', 'mixed');
      // membership CSV import plan (same fixture matrix as the DOM test)
      const groups = [
        { attrs: { name: ['staff'], member: ['alice@x.test', 'bob@x.test'] } },
        { attrs: { name: ['team'], member: ['carol@x.test'] } }
      ];
      const people = [{ attrs: { name: ['alice'] } }, { attrs: { name: ['bob'] } }, { attrs: { name: ['carol'] } }];
      const plan = w.ShenaReports.membershipImportPlan([
        ['staff', 'alice', 'add'], ['staff', 'carol', 'add'], ['staff', 'bob', 'remove'],
        ['team', 'carol', 'remove'], ['ghost', 'alice', 'add'], ['staff', 'ghosty', 'add'],
        ['staff', 'bob', 'sideways']
      ], groups, people);
      assertEq(plan.map((e) => e.verdict).join(','), 'skip,add,remove,remove,conflict,conflict,conflict',
        'verdicts per row');
      assertEq(plan[5].reason, 'gimport.reason.unknownMember', 'unknown member reason');
      assertEq(plan[6].reason, 'gimport.reason.badAction', 'bad action reason');
    });

    await test('perf: 5k-entry directory renders one page (windowed), stays interactive', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      for (let i = 0; i < 5000; i++) {
        fakePeople.push({ attrs: { name: ['u' + String(i).padStart(4, '0')], displayname: ['User ' + i], uuid: ['px' + i] } });
      }
      try {
        w.location.hash = '#/users';
        const t0 = Date.now();
        w.App.route();
        await sleep(150);
        const view = w.document.getElementById('view');
        const rows = view.querySelectorAll('tbody tr');
        assertEq(rows.length, 15, 'only PAGE_SIZE rows in the DOM for 5004 entries');
        assertIncludes(view.textContent, 'of 334', 'pagination reports the full 334 pages');
        assertIncludes(view.textContent, '5004', 'total count shown');
        assert(Date.now() - t0 < 5000, 'render within a generous budget even in jsdom');
      } finally {
        fakePeople.splice(4); // restore the shared fixture
      }
    });

    await test('a11y: skip link + aria-current on the active nav item', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(30);
      const skip = w.document.querySelector('a.skip-link');
      assert(skip, 'skip link present');
      assertEq(skip.getAttribute('href'), '#view', 'skip link targets the main view');
      const current = w.document.querySelector('.sidebar a.nav-link[aria-current="page"]');
      assert(current, 'active nav item carries aria-current=page');
      assertIncludes(current.textContent, 'Users', 'aria-current marks Users on the users route');
      const reportsLink = [...w.document.querySelectorAll('.sidebar a.nav-link')]
        .find((a) => a.getAttribute('href') === '#/reports');
      assert(reportsLink, 'Reports appears in the nav for people managers');
    });

    await test('locale packs: apply honours only known string keys; load is sandboxed', async () => {
      const dom = makeDom(null);
      const w = dom.window;
      const origSave = w.t('common.save');
      const origDel = w.t('common.delete');
      const applied = w.ShenaI18n.applyPack({ 'common.save': 'Speichern', 'bogus.key': 'x', 'common.cancel': 7 });
      assertEq(applied, 1, 'only known keys with string values applied');
      assertEq(w.t('bogus.key'), 'bogus.key', 'unknown keys never enter the table');
      let fetched = '';
      w.fetch = async (url) => {
        fetched = String(url);
        return { ok: true, status: 200, json: async () => ({ 'common.delete': 'Löschen' }) };
      };
      assertEq(await w.ShenaI18n.loadPack('de'), true, 'pack loads');
      assertIncludes(fetched, 'locales/de.json', 'same-origin pack URL');
      assertEq(w.t('common.delete'), 'Löschen', 'pack override live');
      assertEq(w.ShenaI18n.current(), 'de', 'current locale tracked');
      let threw = false;
      try { await w.ShenaI18n.loadPack('../secrets'); } catch (e) { threw = true; }
      assert(threw, 'traversal-shaped locale codes rejected');
      w.fetch = async () => { throw new Error('must not be called'); };
      assertEq(await w.ShenaI18n.loadPack('en'), false, 'en = core, no fetch at all');
      // Missing pack → error, caller decides (Settings shows the note).
      w.fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
      threw = false;
      try { await w.ShenaI18n.loadPack('fr'); } catch (e) { threw = true; }
      assert(threw, 'HTTP 404 pack surfaces as an error');
      // Restore the English core for any later assertions.
      w.ShenaI18n.applyPack({ 'common.save': origSave, 'common.delete': origDel });
      assertEq(w.t('common.save'), origSave, 'English core restored');
    });

    await test('idle watchdog: inactive session is fully signed out', async () => {
      const dom = makeDom([]);
      const w = dom.window;
      w.Store.setUser({ name: 'alice', display_name: 'A', mail: '', roles: [], token: 't', authMethod: 'sso' });
      // Force the SAME-ORIGIN sign-out path (like the production single-origin
      // deployment): the API must live on the window's origin, and jsdom has
      // no fetch — stub it as a successful /ui/logout call.
      w.SHENASA_CONFIG.apiUrl = 'https://shenasa.example.test/v1';
      w.fetch = async (url) => {
        if (String(url).indexOf('/ui/logout') < 0) throw new Error('unexpected fetch ' + url);
        return { ok: true, status: 303 };
      };
      // 0.001 min ≈ 60 ms so the test doesn't wait a real minute; server
      // logout fetch fails offline -> Auth.signOut is expected to degrade.
      // The watchdog wakes at most once/second, so allow >1s plus margin.
      w.SHENASA_CONFIG.idleTimeoutMin = '0.001';
      w.location.hash = '#/dashboard';
      w.App.route(); // arms the watchdog
      await sleep(1800);
      const login = w.document.getElementById('login-root');
      const app = w.document.getElementById('app-root');
      assert(!login.classList.contains('hidden'), 'login shown after idle timeout');
      assert(app.classList.contains('hidden'), 'shell hidden after idle timeout');
      assertIncludes(login.textContent, 'inactivity', 'idle-out message shown');
      assert(!w.Store.isSignedIn(), 'local session cleared');
      // Watchdog must stay disarmed on the login screen (no zombie timers):
      // if it fired twice, the app root could get resurrected.
      dom.window.close();
    });

    await test('settings: renders config, no mock/demo mode anywhere', async () => {
      const dom = makeDom([]);
      const w = dom.window;
      w.Store.setUser({ name: 'alice', display_name: 'A', mail: '', roles: [], token: 't', authMethod: 'sso' });
      w.location.hash = '#/settings';
      w.App.route();
      await sleep(20);
      const view = w.document.getElementById('view');
      assert(view.querySelector('[name=apiUrl]'), 'apiUrl field');
      assert(view.querySelector('[name=oidcClientId]'), 'clientId field');
      assert(view.querySelector('[name=theme]'), 'theme select');
      assert(view.querySelector('[name=idleTimeoutMin]'), 'idle sign-out field');
      assertEq(view.querySelector('[name=idleTimeoutMin]').getAttribute('type'), 'number', 'idle field numeric');
      assert(view.querySelector('[data-settings-test]'), 'test-connection button');
      assertEq(view.querySelector('[name=apiUrl]').value, 'https://idm.example.test/v1', 'apiUrl from URL override');
      assertEq(view.querySelector('[name=oauthBase]').value, 'https://idm.example.test', 'derived origin root shown');
      // Live server compatibility row (X-KANIDM-VERSION driven):
      assert(view.querySelector('[data-server-version-row]'), 'server version row rendered');
      assertEq(view.querySelector('[data-server-version]').textContent, '—', 'no API call yet -> version undetected');
      assert(view.querySelector('[data-server-version-row] .badge'), 'compat badge rendered');
      const low = view.innerHTML.toLowerCase();
      assertNotIncludes(low, 'mock', 'no mock mode');
      assertNotIncludes(low, 'demo', 'no demo mode');
      dom.window.close();
    });

    await test('XSS: injected <img> in displayname stays inert', async () => {
      const dom = makeDom(['idm_people_admins']);
      const w = dom.window;
      w.location.hash = '#/users';
      w.App.route();
      await sleep(20);
      const view = w.document.getElementById('view');
      assert(!view.querySelector('img'), 'no <img> element materialised');
      assertIncludes(view.innerHTML, '&lt;img', 'payload rendered as escaped text');
      assertEq(typeof w.__pwned, 'undefined', 'no handler executed');
      // user detail page too
      w.location.hash = '#/users/carol';
      w.App.route();
      await sleep(20);
      assert(!view.querySelector('img'), 'no <img> on detail page');
      assertIncludes(view.innerHTML, '&lt;img', 'escaped on detail page');
      dom.window.close();
    });
  }

  // ------------------------------------------------------------------
  console.log(`\npassed: ${passed}, failed: ${failed}, skipped: ${skipped}`);
  if (skipped && process.env.REQUIRE_FULL_TESTS === '1') {
    console.error('Full suite required. Skipped tests block release.');
    process.exitCode = 1;
  }
  if (failed) {
    console.error('\nFAILURES:');
    for (const f of failures) console.error(`  - ${f.name}: ${f.err && f.err.message ? f.err.message : f.err}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('test runner crashed:', err);
  process.exit(2);
});
