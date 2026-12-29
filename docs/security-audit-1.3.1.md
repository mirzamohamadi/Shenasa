# Shenasa v1.3.1 — Security & Technical Audit

Audit date: 2026-10-25. Scope: the full shipped codebase (`js/`, `scripts/`,
`deploy/`, `index.html`, `css/`) plus the test suite state. Method:
line-by-line review of every XSS sink, the OIDC/auth flows, token storage,
deploy scripts and container/proxy configs, plus the project's own
`npm run check` suite.

Companion document to `security-audit-1.0.0.md` (pre-1.0 evidence). This
report is the baseline for the v1.3.2 hardening patch and the v1.4+ feature
work (Splunk/SIEM reporting, AD sync, Linux identity integration).

---

## Executive summary

- **No Critical findings.** 5 Medium, 12 Low, ~10 Info.
- The core security design is **sound and unusually disciplined** for a
  dependency-free SPA: PKCE S256 / state / nonce are textbook-correct and
  replay-safe, tokens never touch `localStorage`, every XSS sink is escaped,
  `isSafeHttpUrl` rejects the known bypass classes, CSV exports have
  formula-injection guards, i18n packs are genuinely allowlisted, and the
  deploy configs ship `frame-ancestors 'none'` + `X-Frame-Options: DENY` +
  HSTS at the header level.
- The findings that matter are (1) the unauthenticated `?apiUrl=` override,
  (2) an nginx `add_header` inheritance drop that silently strips security
  headers from SPA responses in the single-origin topology, (3) a dev server
  that can serve private TLS keys on the LAN, (4) a bootstrap path that can
  print the recovered admin password, and (5) deploy containers missing
  cap-drop / no-new-privileges hardening.
- Test-suite status at audit time: 37 passed / 1 failed / 19 skipped.
  The single failure is environmental (`.github/workflows/ci.yml` absent in
  this working copy), not a code defect. 19 DOM tests skipped because
  `jsdom` was not installed in this working copy.

---

## Part 1 — Core files (auth / api / store / validation / config / ui / index.html)

### 1.1 Verified correct (no findings)

- **PKCE S256** (`js/auth.js:142-155`): 64-byte verifier (86 base64url
  chars, inside RFC 7636's 43–128 range), SHA-256 challenge with explicit
  `code_challenge_method=S256`, entropy from `crypto.getRandomValues`.
- **State** (`js/auth.js:156,182-185`): 192-bit random, strict `!==`
  comparison before any use, deleted before the token exchange → code
  replay fails cleanly.
- **Nonce** (`js/auth.js:121-123,141,157`): 192-bit random, strict-equal
  check in `validateClaims`.
- **Claims validation** (`js/auth.js:101-125`): `iss`/`aud` (string+array)/
  `exp`/`nonce` all enforced; unparseable `id_token` is rejected.
- **No open redirect**: the only `location.assign` targets are the
  authorise and logout URLs, both guarded by `isSafeHttpUrl`
  (`js/auth.js:148,170,536-539`); callback cleanup uses `pathname` only
  (`js/app.js:422-423`).
- **Token storage**: `sessionStorage` only (`js/store.js:31,41`);
  `restore()` shape-validates the blob so storage tampering cannot forge
  roles (`js/store.js:38-73`). The OAuth2 access token is never stored or
  sent (`js/auth.js:217-235` — SSO rides the Kanidm web-session cookie,
  exactly matching Kanidm's token-trust model). No token is ever logged or
  placed in a URL (the one by-design exception, the credential-reset intent
  token, is referrer-mitigated via `no-referrer`).
- **Escaping discipline**: `Ui.esc` (`js/ui.js:13-16`) covers
  `& < > " '` and is safe for element and attribute contexts; toasts,
  dialogs and `el()` use `textContent`; every `pages.js` render callback
  passes dynamic values through `esc()`; dynamic hrefs are hash-relative
  with `encodeURIComponent`. No `eval`, `new Function`, `document.write`
  or inline handlers anywhere in `js/`.
- **CSRF posture**: no state-changing GETs authored by Shenasa except the
  upstream-designed credential-reset intent route (see 1.2 #5); everything
  else relies on Kanidm's SameSite cookies + CORS, as designed.
- **CSP / headers**: meta CSP complete for meta-deliverable directives;
  `frame-ancestors 'none'` (invalid in `<meta>`) is verified delivered as
  an HTTP header in all five deploy configs, alongside `X-Frame-Options:
  DENY` and HSTS `preload`. No CDNs → no SRI needed.
- **Callback race**: `boot()` awaits the token exchange before registering
  the hashchange listener; state/verifier deletion ordering prevents
  replay. Idle sign-out has no race (throttled timestamps, 60 s watchdog,
  full server-side sign-out).

### 1.2 Findings

| # | Sev | Location | Finding & fix |
|---|-----|----------|---------------|
| 1 | **Medium** | `js/config.js:101,117-125` | `?apiUrl=` override lets a crafted link point the whole client (and the SSO sign-in) at any attacker-controlled https host — credential phishing under the trusted origin's URL bar; silently overrides persisted config; `connect-src 'self' https:` completes the channel. **Fix (pick one):** (a) drop the query override for `apiUrl` (Settings-only), (b) restrict query-overridden `apiUrl` to the SPA origin's registrable domain, or (c) render a prominent non-dismissible banner when the effective API origin differs from the SPA origin. (b) is the strongest cheap fix. |
| 2 | Low | `js/auth.js:176` | OIDC `?error=` redirect responses are silently ignored (error params left in the URL, no user message). Handle `q.error` and surface `error_description`. |
| 3 | Low | `js/auth.js:108-114` | No `azp` check when `aud` is an array (OIDC Core §3.1.3.7). Latent (Kanidm issues single-audience tokens); add `claims.azp === client_id` in the array branch. |
| 4 | Low | `js/api.js:42-64` | In-flight GET de-duplication keys on URL only — a sign-out/sign-in mid-flight can hand session B session A's response. Add a session epoch to the dedup key or clear `_inflightGets` on session change. |
| 5 | Low | `js/api.js:217-220` | Credential-reset intent is a **state-changing GET** (upstream design; route is marked TODO upstream). Under `SameSite=Lax` a crafted top-level link could mint an intent token in an admin's session. Mitigate with a confirmation interstitial; the method itself can't be fixed client-side. |
| 6 | Low | `js/config.js:160-165` | `save()`/`reset()` don't guard `localStorage.setItem` (Safari private mode, quota) → unhandled throw in Settings. Wrap and surface via `Ui.toast`. |
| 7 | Low | `js/ui.js:82,86` | `openModal` string bodies go to `innerHTML` by-contract "escaped at call sites" — the structural injection point; all current call sites comply. Long-term: Trusted Types. |
| 8 | Low | `js/ui.js:413-422` | `fieldHtml` mutates `input.replace('class="input"', …)` — dangling `<label for>` when a custom input lacks the literal string (a11y bug). Build the id explicitly. |
| 9 | Info | `js/auth.js:96-100` | No JWT signature verification — inherent client-side; soundly mitigated by TLS + PKCE + state + claim checks. JWKS + `crypto.subtle.verify` would be the only upgrade path. |
| 10 | Info | `js/auth.js:68` | Deprecated `escape()` for JWT payload decoding — prefer `TextDecoder`. |
| 11 | Info | `js/auth.js:115` | No clock-skew allowance on `exp` (UX nit). |
| 12 | Info | `js/auth.js:207` | `res.json()` unguarded on a 2xx token response — raw SyntaxError surfaces. |
| 13 | Info | `js/auth.js:504-512` | Elevated step-up bearer persisted in `sessionStorage` (standard; expires ~600 s). Could be held memory-only. |
| 14 | Info | `js/ui.js:330,346,352,376,380,437` | Chart colors / selector names are developer-controlled today; keep validated (`/^#[0-9a-f]{3,8}$/i`, quoted selectors) if they ever become user-derived. |
| 15 | Info | `index.html:8` | `connect-src 'self' https:` deliberately broad for the configurable `apiUrl`; tightenable per deployment once #1 is fixed. `upgrade-insecure-requests` and Trusted Types absent (optional hardening). |

---

## Part 2 — pages.js / app.js / i18n / scripts / deploy

### 2.1 Verified correct (no findings)

- **XSS across all `pages.js` sinks** — dynamic values (usernames, group
  names, descriptions, map values, credential labels, route segments)
  escaped in element and attribute contexts (`pages.js:207,225,792,911,
  1548,1704,2146,2939` …); external links derive from the validated
  `apiUrl`.
- **i18n pack loading** (`js/i18n.js:499-528`): `fetch` + `JSON.parse` +
  allowlisted merge (only keys already in the English `STRINGS` table,
  string values only); locale code regex-validated twice and
  `encodeURIComponent`-ed into the fetch — no eval, no path traversal, no
  HTML injection via translations.
- **CSV parsing** (`js/pages.js:739-767`): quotes, `""`, commas-in-quotes,
  CRLF/LF/CR, unterminated final field, trailing rows — all correct.
- **CSV formula-injection guards** on export (`js/pages.js:714-721,
  2808-2811`): cells starting with `= + - @ \t \r` get an apostrophe
  prefix; RFC 4180 quoting.
- **Pagination** (`js/ui.js:246-256`, `js/pages.js:199-256`): clamped,
  buttons re-bound per render, no stale captures.
- **Two-domain CORS** (`deploy/nginx/two-domain.conf.example:30-46`):
  pinned origin (no reflection), empty `$cors_origin` omits ACAO, preflight
  handled. Same discipline in the Caddyfile appendix.
- **Shell scripts**: `set -euo pipefail` everywhere; domain validation
  before `sed` interpolation; `mktemp` + `trap EXIT` cookie jars;
  `stty -echo` password entry; `jq --arg` for all JSON bodies.
- **docker-compose**: Kanidm bound to `127.0.0.1` only, config/TLS `:ro`
  mounts, named volumes, `restart: unless-stopped`,
  `KANIDM_ACCEPT_INVALID_CERTS: "false"`, pinned image tags.
- **`check-syntax.js`**: correct, including the inline-`<script>` CSP
  guard.

### 2.2 Findings

| # | Sev | Location | Finding & fix |
|---|-----|----------|---------------|
| 1 | **Medium** | `deploy/nginx/single-origin.conf.example:33-38` | nginx `add_header` inheritance drop: because `location /admin/` declares its own CSP, the five server-level headers (HSTS, nosniff, frame-deny, referrer, permissions) are **not sent for any SPA response**. Fix: move CSP to server level or repeat the set via a shared `include snip.headers;`. (Two-domain config is fine.) |
| 2 | **Medium** | `scripts/serve.js:44-56,81` | The dev server's dotfile-only filter does not protect non-dot secrets: `deploy/tls/key.pem`, `deploy/tls/ca-key.pem`, `deploy/out/*` are served, and it binds `0.0.0.0`. Severity rises to High on a machine holding production certs. Fix: bind `127.0.0.1` and refuse to serve anything under `deploy/tls` and `deploy/out`. |
| 3 | **Medium** | `deploy/bootstrap.sh:74-83` | The early `grep 'new_password'` guard prints the full recover-account output — **including the new idm_admin password** — to stderr (capturable in CI logs) on older Kanidm output formats, then dies before the fallback parser can run. Fix: run both parsers unconditionally; only print output on final failure, redacted (`sed -E 's/(password[^:]*):.*/\1: ***REDACTED***/I'`). |
| 4 | Low | `js/pages.js:1899-1905,2155-2174` | Delete flows (OAuth2 client, service account, API token) lack try/catch → unhandled rejections and silent failures. |
| 5 | Low | `js/pages.js:297-298,331,1272-1280,2676` | Plain-object maps keyed by untrusted strings (`__proto__`/`constructor` reads) → spurious checkbox state, doomed adds misreported. Use `Object.create(null)` or `Map`. |
| 6 | Low | `js/pages.js:787,1340` | UTF-8 BOM defeats CSV header detection (Excel's "CSV UTF-8") → header row treated as data. Strip `^\uFEFF` in `parseCsv`. |
| 7 | Low | `js/pages.js:237-244,1206-1211` | Debounced search re-render replaces the whole table container and destroys the focused search input (caret + IME loss). Re-focus/restore after render. |
| 8 | Low | `scripts/serve.js:80` | Unhandled read-stream `error` event can crash the dev server (file removed between `stat` and stream). |
| 9 | Low | `deploy/setup.sh:67-92` | No `umask 077` — private keys group/world-readable until the `chmod 600`. |
| 10 | Low | `deploy/setup.sh:101-104,278-279` | Stale quickstart `ca.pem` breaks the Caddy proxy and readiness curl when an operator later installs public certs. Add `--no-local-ca` handling or documented removal. |
| 11 | Low | `deploy/bootstrap.sh:100,116`, `deploy/seed.sh:87,94` | Password/token visible in process argv (`jq --arg`, `curl -H`). Pass via stdin/`-K` config; document the single-admin assumption. |
| 12 | Low | `deploy/seed.sh:105-129` | CLI-supplied names interpolated unvalidated into API URL paths. Validate (`^[a-z0-9][a-z0-9-]*$`) or URL-encode. |
| 13 | Low | `deploy/docker-compose.yml:47-62`, `deploy/Dockerfile.ui` | No `cap_drop: [ALL]` / `security_opt: [no-new-privileges:true]` / `read_only` for Caddy; no `USER` in Dockerfile.ui; no kanidm healthcheck (Caddy answers 502 during boot). |
| 14 | Info | `js/ui.js:108,117` | Modal keydown listener leaks if `onMount` throws — wrap and close. |
| 15 | Info | `js/pages.js:734-736` | JSON export skips the PII masking the CSV export applies (consistent only because Kanidm ACLs filter attributes today). Align both exports. |
| 16 | Info | `js/pages.js:769-836` | User CSV import has no dry run (group import does) — design inconsistency. |
| 17 | Info | deploy configs | `connect-src 'self' https:` deliberately broad; HSTS on `Caddyfile.ui`'s plaintext listener is inert; `setup.sh` sed rewrite of `config.js` silently matches nothing if defaults drift. |

---

## Test-suite state at audit time

```
npm run check → 37 passed / 1 failed / 19 skipped
```

- The one failure (`CI: shell scripts run under bash; integration image
  pinned`) is **environmental**: `.github/workflows/ci.yml` is absent from
  this working copy. Not a code defect.
- 19 DOM tests skipped because `jsdom` is not installed in this working
  copy. Run `npm install && npm test` for the full suite.

---

## Prioritised remediation plan (proposed v1.3.2)

1. **Before anything else** — `?apiUrl=` override restriction (Part 1 #1).
2. **Deploy-critical** — nginx header inheritance (Part 2 #1), dev-server
   secret exposure (Part 2 #2), bootstrap password leak (Part 2 #3),
   container hardening + healthcheck (Part 2 #13), `umask 077` (Part 2 #9).
3. **Robustness batch** — Low findings: OIDC error handling, `azp`, dedup
   session epoch, BOM, prototype-pollution maps, try/catch on deletes,
   search re-focus, storage guards, stream error handler.
4. **Hygiene batch** — Info findings (TextDecoder, clock skew, modal
   try/catch, JSON-export PII parity, dry-run for user CSV import).

## Feature-feasibility baseline (input to v1.4+ planning)

Verified against the Kanidm **v1.11.2** source tree, the official book and
GitHub issue #1553 (October 2026 — **1.11.2 is the current stable line;
no 1.12 exists yet**):

| Planned capability | Upstream reality (1.11.2) | Verdict for Shenasa |
| --- | --- | --- |
| Splunk / SIEM reporting | Kanidm emits a single tracing log stream (stdout → journald); OTLP **traces** only; **no audit-event REST API**; monitoring explicitly early-stage | Log shipping must be a deploy-layer concern (OTel collector / SC4S → Splunk HEC); Shenasa-side reporting builds on existing `/v1` data + optional Splunk query integration |
| Active Directory sync | `kanidm-ldap-sync` requires **RFC4533** (OpenLDAP/389DS/FreeIPA documented); **AD does not implement RFC4533**; no password passthrough (`unicodePwd` unreadable); no write-back | Entry-level AD sync requires a **custom sync agent** (DirSync/uSNChanged → `POST /scim/v1/Sync`); password continuity is **not** achievable via supported paths |
| Sync-account UI | `POST /scim/v1/Sync` + `GET /scim/v1/Sync` and `/v1/sync_account*` routes are **stable, not dev-flagged** | A real, source-verified **Sync page** is possible now |
| Linux PAM/NSS (kanidm-unixd) | Mature; TOTP-capable PAM **plumbing** exists but the Kanidm provider implements **Password only** (GitHub issue #1553); TOTP applies to the web/LDAP credential; offline cache with TPM-bound Argon2ID; no nsswitch sudoers | **MFA at OS login/sudo is upstream-blocked today**; deploy guides + POSIX/SSH-attribute UI management are achievable now |
| SSH | `ssh_publickey` attribute + `kanidm_ssh_authorizedkeys` (unixd-cached) is the blessed path; ssh-agent tooling long removed; no MFA for SSH keys | UI management of SSH keys per user is achievable; SSH MFA is upstream-blocked |
