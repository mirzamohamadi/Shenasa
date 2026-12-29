# Changelog

All notable changes to Shenasa are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
adheres to [Semantic Versioning](https://semver.org/).

## [1.6.0] - 2026-12-29

### Native Kanidm navigation and glass theme

- Added optional direct Kanidm group navigation, exact SPN mapping, service outage fallback and an explicit no-role view.
- Retained single-origin rules and the service editor. Static installations remain opt-in for RBAC.
- Refreshed light, dark and mobile layouts with offline glass surfaces, focus indicators and reduced-transparency support.
- See [upgrade notes](docs/UPGRADE-RBAC.fa.md) and [role configuration](deploy/rbac/README.md).

## [1.5.1] - 2026-12-29

- Added per-directory read-only and custom roles with separate UUID filters for visibility and changes.
- Enforced exclusions across delegated roles, group member lists, reports and recycled entries.
- Added selective field access, scoped editing and recovery, and [upgrade guidance](docs/RELEASE-NOTES-v1.5.1.md).

## [1.5.0] - 2026-12-29

- Added an optional server-backed Shenasa access manager with group roles, directory views and delegated recovery.
- Added a Policies tab with editable account settings and reviewed group-to-group copies.
- Updated SCIM proxy examples, Windows integration tests, CI version coverage and release checks.
- See [upgrade notes](docs/RELEASE-NOTES-v1.5.0.md) for deployment steps and limitations.

## [1.4.0] - 2026-12-29

Major feature and hardening release: adds Hybrid **Console / Terminal Mode**,
full **User Security Policies (Account Policies)**, complete **Kanidm Service
Account** lifecycle coverage, **SSH / POSIX / UAT Sessions / System & Sync**
management, official **Kanidm 1.12.x** support (verified against `v1.12.4`),
and fixes every security and functional defect uncovered in the v1.3.2 audit.

### Added

- **Hybrid Console / Terminal Mode (`#/console`, `js/console.js`)**:
  - **Kanidm REST Console (built-in, zero backend)**: interactive terminal
    with command history (`↑`/`↓`), Tab autocomplete, quick-command chips,
    and `kanidm` CLI-style commands (`person`, `group`, `group account-policy`,
    `service-account`, `system oauth2`, `domain`, `recycle`, `system`,
    `whoami`, `reauth`), low-level `/v1/raw/{search,create,modify,delete}`,
    and direct `api <METHOD> <PATH> [JSON]` calls over the live session.
  - **OS Terminal (WSS Bridge, optional sidecar in `deploy/terminal-bridge/`)**:
    zero-dependency Node.js RFC 6455 WebSocket shell bridge verified live
    against Kanidm `GET /v1/self` + `REQUIRED_ROLES` (`system_admins,idm_admins`),
    Origin allowlist, non-root container (`cap_drop: ALL`), idle timeout,
    and JSON audit logging. Configured via Settings → `terminalWsUrl` (`wss://`
    or loopback `ws://`).
- **User Security Policies (Account Policies)**:
  - **Group detail**: enable `account_policy` (`POST /v1/group/{id}/_attr/class`
    `["account_policy"]`) and manage all 8 source-verified Kanidm policy
    attributes (`credential_type_minimum`, `authsession_expiry`,
    `privilege_expiry`, `auth_password_minimum_length`,
    `allow_primary_cred_fallback`, `limit_search_max_results`,
    `limit_search_max_filter_test`, `webauthn_attestation_ca_list`) with
    `DELETE` reset support (`libs/client/src/group.rs`).
  - **User detail**: displays applied `account_policy` groups, computes the
    **effective security policy** (strictest-wins across groups), allows
    one-click policy assignment/removal, quick-create & apply of a new policy
    group, and immediate **Lock (expire now) / Unlock (clear expiry)** actions.
- **Complete Kanidm Service Account Management**:
  - Edit service accounts (rename `name`, `displayname`, `entry_managed_by`,
    multi-valued `mail`), validity editing + lock/unlock, generated password
    status & one-time reset (`_credential/_status`, `_credential/_generate`
    with Copy + QR), active session (UAT) listing/revocation, SSH public keys,
    POSIX/Unix extensions (`gidnumber`, `shell`), group memberships, and
    legacy `_into_person` migration helper (verified against
    `libs/client/src/service_account.rs`).
- **Active Session (UAT) management**: list and revoke active User Auth Tokens
  on **Sessions**, **User detail**, and **Service account detail** via
  `GET/DELETE /v1/account/{id}/_user_auth_token`.
- **SSH Public Keys & POSIX/Unix extensions** on Users, Groups, and Service
  Accounts.
- **System & Directory page (`#/system`)**: editable Password Badlist &
  Denied Names (`POST/DELETE /v1/system/_attr/*`), searchable Schema Explorer
  (AttributeTypes & ClassTypes), Access Control Profiles, **Server Features**
  (Kanidm 1.12 Account Signup toggle via `/scim/v1/Feature`), **Outbound
  Messages Queue** (`Resend`, `Mark Sent`, `Send Test`), **Legacy
  Applications** (`/scim/v1/Application`), and **Sync Accounts (SCIM)**
  (create, generate/destroy sync token, Finalise, Terminate).
- **100% Kanidm v1.12.4 Person, OAuth2, Domain & Profile UI coverage**:
  - **User detail**: RADIUS secret show/rotate/delete (`/_radius`), Client
    Certificates X.509 list/upload (`/_certificate`), POSIX password
    set/clear (`/_unix/_credential`), Email credential-reset link
    (`/_credential/_update_intent_send`), Send test message, Helpdesk User
    Identity Verification (`/_identify_user`), and Application Passwords
    create/revoke (`/scim/v1/Person/{id}/Application/*`).
  - **OAuth2 App detail & Domain settings**: Application/Domain logo
    upload/delete (`/_image` multipart) and OAuth2 Claim Map Join Strategy
    (`csv` / `ssv` / `array`).
  - **Profile**: **My Applications (SSO links)** card (`GET /v1/self/_applinks`).
- **Kanidm 1.12.x compatibility**: verified against `v1.12.4` and added
  `[1, 12]` to `Store.SUPPORTED_KANIDM`.

### Security

- **Bearer token revocation on sign-out**: `Auth.signOut()` now calls
  `GET /v1/logout` with the active Bearer token before clearing local state
  (verified in `server/core/src/https/v1.rs`), closing passkey and stepped-up
  sessions immediately server-side instead of leaving tokens valid until expiry.
- **Credentials truly removed from `curl` argv**: `deploy/bootstrap.sh` and
  `deploy/seed.sh` now pipe JSON auth bodies over `stdin` (`-d @-`).
- **Nginx two-domain CORS hardening**: added `Vary: Origin`,
  `Access-Control-Expose-Headers: X-KANIDM-VERSION`, and conditional
  `Access-Control-Allow-Credentials` only when Origin matches.
- **Container & CI hardening**: pinned `caddy:2.8.4-alpine` in
  `deploy/docker-compose.yml` and `deploy/Dockerfile.ui`, changed Caddy
  `depends_on` to `condition: service_healthy`, added `permissions: contents: read`
  in `.github/workflows/ci.yml`, and updated CSP `connect-src` to include `wss:`.
- **Prototype-safe lookup & CSV guard**: replaced plain `{}` with
  `Object.create(null)` in `Pages.reports` (`peopleSet`), added a 5 MB file
  size cap and client-side row validation to user CSV import.

### Fixed

- **OIDC `?error=` callback handling**: `app.js` now invokes
  `Auth.handleRedirectCallback` when `params.error` is present (not only
  `params.code`), so IdP sign-in denials are properly surfaced.
- **Navigation race conditions**: added `App.routeEpoch()` checks across all
  async page renderers and report workers so fast navigation never overwrites
  the current page or leaks background fan-out calls.
- **Settings fixes**: `Domain settings` Save button now has `type="button"`
  (preventing native form submit/reload) and sends `[]` when clearing display
  name; changing `locale` now captures `prevLocale` before mutating config so
  the page reloads as intended; custom inputs now carry matching `id`s for
  `<label for>`.
- **App detail fixes**: deleting the last redirect origin now sends an empty
  array purge (`[]`), fixed the click event listener leak across re-renders,
  and added `try/catch` to `mapRemove`.
- **Error toast accuracy**: HTTP 403 on read-only sessions now shows the
  step-up hint only for write requests, keeping role guidance on `GET` reads.
- **Dashboard performance**: computes analytics from `Api.stats()` data via
  `Api.computeAnalytics()` instead of fetching `/person` and `/group` twice.
- **Misc UI & deploy fixes**: removed duplicate `i18n.js` keys
  (`svc.tokens.issuedTitle`, `role.desc.domain_admins`), fixed double-escaping
  in the step-up button, added WCAG modal focus trap in `Ui.openModal`, parsed
  API token expiry in UTC, added `/ui/*` to Topology B same-origin proxies
  (`Caddyfile.example`, `setup.sh`, `two-domain.conf.example`), fixed `seed.sh`
  sending illegal `displayname` on groups and `setup.sh --seed` passing
  `--operators-group`, added v1.1–v1.3 roles to `bootstrap.sh` `ROLE_GROUPS`,
  and included `locales/` in `setup.sh`, `Dockerfile.ui`, and `Makefile`.

## [1.3.2] - 2026-10-25

Hardening patch after a full technical and security audit of v1.3.1
(findings + feasibility matrix in `docs/security-audit-1.3.1.md`).
No new features.

### Security

- **`?apiUrl=` query override restricted to the deployment's own registrable
  domain**: the query override is unauthenticated, and a crafted link could
  previously re-point the whole client (and the SSO sign-in) at an attacker's
  server — a credential-phishing page rendered under the trusted origin's
  URL bar, silently overriding localStorage AND the shipped defaults.
  Deliberate exceptions: loopback SPA origins (dev quick start) and the
  Settings-page override (explicit operator action, unrestricted by design).
  Known limitation, documented: multi-part public suffixes (co.uk) can
  false-ALLOW — the login page therefore ALSO renders a prominent banner
  whenever the API origin differs from the SPA origin.
- **Container hardening**: `no-new-privileges` on both services; Caddy drops
  ALL capabilities and keeps only `NET_BIND_SERVICE`; Kanidm gets the
  upstream healthcheck (`/sbin/kanidmd scripting healthcheck`, verified
  against the `kanidm/server` Dockerfile).
- **Secrets out of argv**: `bootstrap.sh`/`seed.sh` pipe the password into
  `jq` (no `--arg`) and pass the bearer token to `curl` via a 0600 `-H @file`
  temp file, so no secret is visible in the process list. recover-account
  failure output is redacted before echoing.
- **setup.sh hardening**: `umask 077` for generated TLS material and rendered
  configs; staged SPA files get 755/644; a `--no-local-ca` flag drops a stale
  quickstart CA; the staged `config.js` substitution is sanity-checked after
  `sed` (a re-unzip could otherwise silently no-op and point the UI at the
  wrong origin).

### Fixed

- OIDC `azp` enforcement per Core §3.1.3.7: a multi-audience ID token without
  `azp` naming this client was accepted before; it is now rejected.
- 60 s clock-skew allowance on `exp` (tokens seconds from expiry on skewed
  clients were strictly rejected).
- The OIDC error response (`?error=access_denied&…`) on the redirect callback
  is surfaced to the user instead of being silently ignored.
- In-flight GET de-duplication is keyed on the session epoch, so a
  sign-out/sign-in mid-flight can no longer hand the new session the previous
  session's response.
- `deploy/nginx/single-origin.conf.example`: the `/admin/` location now
  repeats the full security-header set (nginx drops inherited `add_header`
  lines as soon as a location declares any — the SPA responses lost HSTS).
- CSV import in the reports page handles Excel's UTF-8 BOM; `fieldHtml`
  generates `id="f-<name>"` inline so `<label for>` always binds (the old
  `replace` heuristic was a no-op for custom inputs).
- Sign-out's `res.json()` handling, modal `onMount` errors, and the
  reset-link confirmation flow hardened; `Object.create(null)`-based
  prototype-safe state maps in pages.js.
- The repo's `.github/workflows/ci.yml` was missing from the shipped zip
  (the CI badge was red): smoke + integration jobs restored.

### Added (deploy templates only — no runtime dependency)

- **Splunk log shipping templates** (`deploy/splunk/`): OpenTelemetry
  Collector config (filelog/journald receivers → `splunk_hec` exporter with
  the token injected via `SPLUNK_HEC_TOKEN`) and a compose override, image
  pinned to an exact version. Kanidm 1.11.x exposes NO REST audit-log API —
  shipping is the supported path; the Shenasa UI intentionally keeps no
  direct Splunk connection.

## [1.3.1] - 2026-08-17

Hardening patch after a full source review of v1.3.0. No new features.

### Security

- **Connection URL allow-list**: `apiUrl` and `oidcRedirectUri` (query, localStorage, Settings, login rescue) now accept only `https://…` or loopback `http://localhost` / `127.0.0.1` / `[::1]`. `javascript:`, `data:`, `file:` and remote `http://` values are dropped so they cannot become `location.assign` / `<a href>` sinks.
- SSO start, server logout navigation, the recovery/reset deep-links and the credential-manager `window.open` all refuse a non-allow-listed origin.
- **Dev server path lock-down**: `scripts/serve.js` rejects `..` escape, malformed percent-encoding, and any path segment that is `.git` or otherwise hidden (`.env`, …).

### Fixed

- Reports → expiring-accounts CSV joined rows with a literal `\\n` instead of a newline, so the download was one long line. It now emits real newlines and applies the same spreadsheet formula-injection guard as the users export.
- Clearing a person's email is no longer a silent no-op: `updatePerson` sends Kanidm's empty-array purge form.
- Malformed `%` sequences in the query string or in a hash route no longer crash boot / the router.
- User and group CSV imports are capped at 2000 data rows so a huge file cannot freeze the tab.
- Service-account **Issue API token** dialog showed raw JavaScript (`' + esc(t(…)) + '`) instead of the two option labels, because a `html\`…\`` template mixed in string-concat. The checkboxes now read **Read-write (unchecked = read-only)** and **Shorter token string**, each with a one-line explanation of what ticking them does.

## [1.3.0] - 2026-08-08

Ships the roadmap's **v1.2 "Operations at scale"** and **v1.3 "Deeper
lifecycle"** as ONE release (the v1.2 tag is skipped by product decision;
see `docs/ROADMAP.md`). 67/67 self-tests.

### Added (deeper lifecycle)

- **Per-user credential status card** (user page) — real server truth
  from `GET /v1/person/{id}/_credential/_status` (verified
  `server/core/src/https/v1.rs:1541` +
  `proto/src/internal/credupdate.rs`; identical in v1.10.5/v1.11.0):
  types rendered exactly per the serde enum — Password /
  GeneratedPassword / Passkey (with enrolment labels) / PasswordMfa (TOTP
  labels, legacy security-key labels, backup-code count) — plus the
  credential UUID, an honest empty state (the server answers 200
  `{creds:[]}` when nothing is set), and a 403-tolerant "restricted"
  note for callers without the credential-reset ACPs. Secrets are never
  touched.
- **Onboarding wizard** (Users page): person → baseline groups →
  first-sign-in link with QR hand-off in one guided modal, composing
  only already-verified endpoints (person create, `_attr/member`,
  credential intent). `idm_*` role groups are deliberately excluded from
  the baseline list.
- **Domain settings editor** (Settings page, gated to `domain_admins` —
  the receiver of `idm_acp_domain_admin`; upstream nests `system_admins`,
  NOT `idm_admins`, into that group): domain display name and the
  **account-recovery toggle**, written via `PUT /v1/domain/_attr/{attr}`
  with bare-array bodies and booleans as `"true"/"false"` (verified
  `v1.rs:2499-2600`, `libs/client/src/domain.rs`).
- **Honest account-recovery UX**: upstream verification proved **no admin
  "send recovery email" REST surface exists** — recovery is user
  self-service at `/ui/recover`. Instead of a fake button, the user page
  links to the real recovery page and the domain toggle above controls
  availability (ROADMAP amended to record the finding).


### Added (operations at scale)

- **Bulk user actions with mandatory dry-run** (Users page): checkbox
  column (row + select-all-filtered, selection survives pagination), a
  bulk bar, and two dry-run-first operations —
  - *Add to group*: reads the target group, splits the selection into
    adds vs already-members, then applies with **ONE batched request** —
    `POST /v1/group/{id}/_attr/member` takes a `Vec<String>` of members
    (verified `group_id_attr_post`, `server/core/src/https/v1.rs`;
    identical in 1.10.5/1.11.0). `idm_*` role groups are deliberately
    excluded from bulk assignment (RBAC changes stay per-group).
  - *Set / clear expiry*: per-user table current→new; unchanged rows are
    skipped server-side-free. Clear sends an **empty array**, which is
    precisely Kanidm's attribute-purge form — PATCH semantics are
    purge-then-present per attribute (`ModifyList::from_patch`,
    `server/lib/src/modify.rs:149`), and `idm_acp_people_manage` lists
    `AccountExpire`/`AccountValidFrom` in BOTH `modify_present_attrs` and
    `modify_removed_attrs` (dl14 + dl15). Values are RFC3339
    (`OffsetDateTime::parse`, `valueset/datetime.rs`). Both flows are
    mirrored in the CI integration suite against the real server: batched
    member POST, expiry PATCH, empty-array purge CLEAR, and the
    credential-status read.
- **Group-membership CSV import with dry-run report** (Groups page):
  `group,member,action` rows (action optional: add/remove) are classified
  against live server state as add / remove / no-op (already member, not
  a member) / conflict (unknown group, unknown member, bad action) with
  per-row reasons BEFORE anything is written; applying batches effective
  changes to one request per (group, action) via the verified
  `_attr/member` POST/DELETE.
- **Governance reports** (`#/reports`, people-managers) — all client-side
  over live reads, nothing stored server-side:
  - *Accounts expiring within N days* (+ CSV export) from
    `account_expire`.
  - *Passkey-only adoption per group*: bounded (4×) fan-out of
    `_credential/_status` per person member, 403-tolerant
    (restricted counted separately), classes per the serde enum
    (`proto/src/internal/credupdate.rs`) including the unit `Passkey` and
    `PasswordMfa` forms; nested-group members reported as skipped.
  - *Membership diff* of two group-JSON exports — files parsed locally,
    never uploaded.
- **Canonical group JSON export** (Groups page) —
  `{format, version, generatedAt, groups:[{name, members}]}`; the input
  format of the diff report.
- **Optional community locale packs**: `locales/<code>.json` (strict
  code-shape allowlist, flat `{key: string}`, merged over the English
  table with unknown keys/non-strings ignored) loaded at boot when the
  new `locale` config is set; the audited core stays English-only and the
  English-only guard test still passes. Settings shows a note when a pack
  fails to load. See `locales/README.md`.
- **k6 load-test package** (`docs/load-test/`): SSO-burst script
  (`/v1/self` + `/v1/person` constant-arrival-rate) with interactive
  budgets as k6 thresholds, plus method and sizing guidance; the results
  table is deliberately blank for operators to fill on their hardware.
- **Release automation**: tag-pushed `release.yml` runs the full test
  gate, builds `shenasa-admin-<tag>.zip` (+`.sha256`) and attaches it to
  the GitHub Release, and publishes `ghcr.io/<owner>/shenasa-ui` with
  semver tags. The CI integration suite now runs against **both**
  `kanidm/server:1.10.5` and `:1.11.0` on every commit (matrix).

### Changed

- **Performance: in-flight GET de-duplication** — concurrent identical
  GETs (rapid navigation, widgets loading the same lists) share one
  underlying fetch; the entry is cleared as the request settles, so
  nothing is cached beyond the flight window (no stale reads, no
  cross-user privacy surface).
- **CSP tightening (roadmap v1.2)**: `style-src` drops `'unsafe-inline'`
  everywhere — the meta CSP, the `setup.sh`-generated Caddyfile,
  `Caddyfile.example`, `Caddyfile.ui` and both nginx examples now serve
  `style-src 'self'`. The last inline styles were eliminated (chart
  legend swatches are inline-SVG `fill` attributes — presentation
  attributes are not inline styles — and the noscript notice is a CSS
  class). Guard tests fail on `style=` attributes, `setAttribute('style')`
  and `cssText` in any JS module. `script-src 'self'` unchanged.
- **Accessibility (WCAG 2.2 AA pass)**: skip-to-content link,
  `aria-current="page"` on the active nav item, labelled select-all/row
  checkboxes (`users.select.all/row`), `scope="col"` on all new report
  tables, the focus-visible ring kept across new controls (bulk bar,
  report controls); toasts remain `aria-live` and dialogs `aria-modal`
  with focus management + Escape (pre-existing, re-verified).

### Fixed

- **Blank page at `https://<domain>/admin` (no trailing slash)** on
  single-origin deployments generated by `deploy/setup.sh`: the SPA uses
  relative asset paths, so at `/admin` they resolve to `/css/…` and
  `/js/…` at the site root, fall through to the Kanidm reverse proxy,
  and come back as 404 `text/plain` — which browsers then refuse to
  execute (strict MIME checking) or apply as a stylesheet. The example
  configs already carried the fix; the *generated* Caddyfile did not.
  `setup.sh` now emits `redir /admin /admin/ 308` (matching
  `deploy/Caddyfile.example` and the nginx examples' `return 301`), and
  a regression test requires the redirect in every single-origin config
  and forbids serving the SPA on the exact `/admin` path.


## [1.1.0] - 2026-08-07

**v1.1.0 — "Applications & service accounts"** (`docs/ROADMAP.md`). A
drop-in upgrade for v1.0.0 deployments: replace the files, keep the
compose pin matching the Kanidm version your server already runs, and
re-run `deploy/setup.sh` (it re-stages the SPA and refuses accidental
server downgrades).

### Added

- **Apps page — full OAuth2/OIDC client management** (`#/apps`, gated on
  `idm_oauth2_admins`; every route + payload verified against
  `server/core/src/https/v1.rs` and `libs/client/src/oauth.rs`, identical
  in v1.10.5 and v1.11.0): client list with public/basic badges, create
  **public (PKCE)** or **basic (confidential)** clients
  (`POST /v1/oauth2/{_public,_basic}` using the same `{"attrs":{…}}`
  envelope `deploy/bootstrap.sh` is field-verified against, strict
  redirect matching on by default), edit displayname/landing/strict
  (`PATCH`), delete, **redirect-origins** add/remove, **scope maps**,
  **supplementary scope maps** and **claim maps** add/update/remove via the
  dedicated `_{,sup_,}scopemap/{group}` and `_claimmap/{claim}/{group}`
  endpoints (bare-JSON-array bodies, group segments resolved
  server-side), and a one-time **reveal basic secret** for confidential
  clients. Serialized map rows are parsed tolerantly (JSON form, or the
  legacy `group: [scopes]` / `claim: group: [values]` text forms); rows
  whose server-side shape was not recognised render display-only instead
  of guessing arguments at the server. Public clients deliberately have
  NO secret control.
- **Service accounts page** (`#/svcaccounts`, gated on
  `idm_service_account_admins`; verified against
  `libs/client/src/service_account.rs` and
  `proto/src/{v1/mod.rs,internal/token.rs}`, identical across both
  releases): list/create/delete service accounts — the form enforces the
  server-required `entry_managed_by` group — plus the full **API token
  lifecycle**: list (`GET /v1/service_account/{id}/_api_token` →
  `{token_id,label,expiry,issued_at,purpose}` — read-only/read-write
  badges, expiry rendered or "never"), **issue**
  (`ApiTokenGenerate{label, expiry: nullable epoch seconds, read_write,
  compact}`) with the full token shown **exactly once** — copy button and
  QR hand-off, never persisted — and **revoke** by token id.
- **Domain stat card on the dashboard** (`GET /v1/domain`; tolerant —
  roles without domain-read simply skip the card).
- **Role-accurate 403 guidance for the new areas**: denials on Apps now
  name `idm_oauth2_admins`, on service accounts `idm_service_account_admins`
  (the read-only-session step-up hint still takes precedence when
  applicable).

### Changed

- **Publish hygiene**: shipped defaults in `js/config.js` (and the matching
  rewrite patterns in `deploy/setup.sh`) now use the neutral
  `https://idm.example.com` placeholders instead of a real deployment
  domain; SECURITY.md routes reports through GitHub private vulnerability
  reporting instead of a personal mailbox. A regression test now scans the
  shipped sources for private domains on every run.
- **Default deploy pin flipped to `kanidm/server:1.11.0`** (1.10.5 remains
  the verified alternative — both releases expose identical `/v1` route
  sets). A re-unzipped release zip can therefore never roll an upgraded
  host back *by default*; combined with the new guard below, accidental
  downgrades are now structurally prevented instead of just documented.

### Added (deploy hardening)

- **`setup.sh` downgrade guard**: before starting containers, setup
  compares the compose pin against the image this host actually runs
  (`docker inspect shenasa-kanidm`) and **aborts** with precise re-pin
  instructions when the pin is older — Kanidm migrations are one-way and
  an older server crash-loops with `MG0010DowngradeNotAllowed`. The 120 s
  readiness wait additionally scans the container logs for that exact
  refusal and prints the remediation instead of a generic timeout.
  Forward upgrades print a notice with a 5 s Ctrl+C window (backup
  reminder). Regression-proofed by tests that pin the guard strings and
  require the compose default to sit on a Shenasa-supported release line.

### Fixed

- **Group create/edit sent an ACP-illegal attribute — a REAL 403 against
  live servers**, caught by the first-ever CI integration run
  (kanidm/server:1.11.0): Kanidm groups have no writable displayname.
  dl14/dl15 `idm_acp_group_manage` allows create/modify of
  Name/Description/Mail/Member/EntryManagedBy only, and the delegation ACP
  `idm_acp_group_entry_manager` allows Description/Member only, so every
  `POST /v1/group` carrying `displayname` was rejected for group admins.
  Shenasa's group flows no longer send or offer a display name anywhere:
  create/edit payload, form field, list column and detail row removed,
  validator/OpenAPI aligned, the CI integration suite mirrors the fixed
  payload exactly, and a wiring test fails if displayname ever re-enters
  a group payload. Persons' display names are unaffected (their ACPs do
  allow DisplayName).
- **CI integration suite had never executed** (broken since v1.0.0;
  surfaced on the first v1.1.0 GitHub Actions run): the workflow invoked
  `sh test/integration.sh` and Ubuntu's `sh` is dash, which aborts
  instantly on the script's `set -o pipefail` (`Illegal option`). The
  workflow now runs it under bash explicitly. Reviewing the never-run
  script against the v1.11.0 tree surfaced three more latent bugs, all
  fixed: the default image pinned to `kanidm/server:1.11.0` instead of the
  drifting `:latest` dev channel; the OAuth2 client create used the stale
  internal schema attr `oauth2_rs_name` instead of the verified
  `name`/`displayname`/`oauth2_rs_origin_landing` envelope
  (`libs/client/src/oauth.rs: idm_oauth2_rs_public_create`); and the scope
  grant now uses the dedicated `_scopemap/{group}` endpoint (bare JSON
  array) instead of writing the raw serialized attribute. Regression
  tests cover all four (`test/smoke.test.js`, CI block).
- **Wrong builtin role name in docs and UI copy**: the OAuth2-admin
  builtin group is `idm_oauth2_admins`, not the (nonexistent)
  `idm_oauth2_client_admins` — verified against the dl14/dl15
  `access.rs` receivers (`UUID_IDM_OAUTH2_ADMINS`) and live whoami data.
  Corrected in README, USER-GUIDE, ROADMAP, deploy/README and the group
  capability annotations.

## [1.0.0] - 2026-08-06

First stable public release. Shipped after a full security audit of every
code path (see `docs/security-audit-1.0.0.md`): XSS-sink review, OIDC
claim binding, CSRF/clickjacking posture, CSV injection, dependency audit
(`npm audit`: 0 vulnerabilities), secret scan, and hardened deployment
files. 40/40 self-tests pass.

**Compatibility: Kanidm server 1.10.x** (source-verified against v1.10.5;
the deploy layer pins `kanidm/server:1.10.5`). See the Compatibility
section in the README and `docs/USER-GUIDE.md`.

### Security

- **ID-token claims are now validated** (`Auth.validateClaims`): issuer,
  audience, expiry, and a strict nonce mismatch all abort sign-in. The
  client decodes the id_token for identity/role display only (never sends
  it anywhere, server-side authorisation is untouched), but enforcing the
  flow-binding claims removes token-substitution/confused-deputy vectors.
- **Session-storage restore is shape-validated**: a tampered
  `shenasa.session` blob (e.g. `roles` as a truthy string, which would
  substring-match inside `hasRole`) can no longer forge UI-level roles.
  Server-side enforcement was never affected.
- **CSV export hardened against spreadsheet formula injection**: cells
  starting with `=`, `+`, `-`, `@` (or tab/CR) are prefixed with `'`, so a
  malicious display name can no longer weaponise the exported file when an
  admin opens it in Excel/LibreOffice.
- **Setup hardening**: `deploy/setup.sh` validates the supplied domain(s)
  against a hostname grammar before interpolating them into the rendered
  `server.toml`/`Caddyfile`; the compose file pins `kanidm/server:1.10.5`
  (read-release-notes upgrades instead of a drifting `:latest`) and binds
  the Kanidm HTTPS port to `127.0.0.1` only — Caddy is the sole public
  ingress.
- A missing i18n label on the CSV-import dialog (fell back to the raw key
  `common.upload`) was restored.

- **Settings is now behind authentication.** Previously `#/settings` was
  reachable (and editable) without signing in; anyone with the URL could
  view and rewrite the connection configuration (apiUrl/OIDC client) of
  that browser profile. All application pages — Settings included — now
  require a session. The bootstrap case "no API URL configured at all" is
  still handled by the inline apiUrl field on the login page itself.

- **Sign-out now really ends the server session.** The old sign-out only
  cleared `sessionStorage`, leaving Kanidm's web-session cookie alive —
  "Sign in with SSO" then silently re-authenticated the previous user
  without any prompt (verified against v1.10.5 `https/views/login.rs`).
  Sign-out now calls `GET /ui/logout` (which runs `handle_logout` and
  always destroys the auth-session/bearer/oauth2-req/cu-session cookies):
  fetched in-place on same-origin deployments, or via a top-level
  navigation in two-domain ones. A passkey-mode bearer token, being
  stateless, remains valid until its expiry — Kanidm 1.10 exposes no
  token-revocation endpoint.

### Added

- **Kanidm 1.11 verified support + live server-version detection.** The
  full `/v1` route sets of v1.10.5 and v1.11.0 were diffed and are
  **identical** (100/100 routes), the dl15 builtin ACPs are additive-only
  over dl14 (self-read attribute widening, OAuth2 introspection
  attributes), and the auth scope semantics/privilege-expiry/recycle-bin
  constants are unchanged — so Shenasa now officially supports **both
  1.10.x and 1.11.x** (matrix in the README). The client also reads the
  `X-KANIDM-VERSION` response header (global middleware in both releases)
  on every call and shows the detected server version with a
  supported / NOT supported / not detected badge on the Settings page;
  unknown/absent headers degrade gracefully, and garbage header values are
  rejected (regression tests cover the 1.9/1.10/1.11/1.12/dev boundaries).
- **Public roadmap** (`docs/ROADMAP.md`): v1.1 "applications & service
  accounts" builds on the verified-but-unused 1.10/1.11 REST surface
  (`/v1/oauth2`, `/v1/service_account` incl. API-token issue/revoke),
  v1.2 scale/governance operations, v1.3 lifecycle depth, v2.0 gated on a
  stable upstream 1.12; features with no server API (audit reading,
  revoking other sessions, manual recycle purge) stay tracked-and-blocked.
- **Step-up authentication (write unlock).** Interactive logins (Kanidm web
  login and Shenasa's stepped passkey flow, both with `privileged: false`)
  mint a *privilege-capable* session whose UAT maps to
  `AccessScope::ReadOnly` at the server — every write is denied with a bare
  HTTP 403 **before roles are evaluated** (evidence:
  `process_uat_to_identity` in `server/lib/src/idm/server.rs` and the
  access gates in `server/lib/src/server/access/{delete,modify}.rs` of
  Kanidm v1.10.5). Shenasa now implements the same remedy as the Kanidm
  web UI and the `kanidm reauth` CLI: a one-tap **"Unlock write access"**
  flow (`POST /v1/reauth` → passkey verification → reissued
  `ReadWrite{expiry:+600s}` token swapped into the session). A top-bar
  chip always shows the state: 🔒 read-only (click to step up) or
  ✍ write-until-`<time>`. The Sessions page explains the window and hosts
  the same unlock button. Write-scope is re-fetched from
  `GET /v1/self/_uat` after every sign-in and page reload (never
  persisted client-side).
- **Idle session timeout setting.** `Settings → Idle sign-out (minutes)`
  (`idleTimeoutMin`, 0 = disabled, max 24h; persisted in the public config).
  A watchdog tracks only genuine user input (pointer/keys/wheel/touch),
  and on timeout performs the FULL sign-out — `GET /ui/logout` cross-
  origin fallback included — instead of a modal that would silently keep
  Kanidm SSO able to re-enter. New `login.idleout` copy. Watchdog is
  disarmed on logout/settings-reset.
- **Recycle-bin retention documentation.** The page now states what the
  server enforces: recycled entries live for **7 days** (Kanidm 1.10
  `RECYCLEBIN_MAX_AGE = 7 * 86400`, hard-coded server-side constant —
  `server/lib/src/constants/mod.rs`), then the server purges them on its
  scheduled `PurgeRecycledEvent`. A manual per-object purge button was
  **deliberately NOT shipped**: Kanidm 1.10 exposes no REST endpoint for
  it (verified — `v1.rs` routes, `libs/client` has only
  `recycle_bin_list/get/revive`, and even the official CLI offers only
  list/get/revive). A fake button would be worse than none.
- **Group capability descriptions.** The groups list and group detail now
  show what members of each group can do: built-in `idm_*` role groups get
  an annotated summary derived from the Kanidm 1.10 builtin ACPs
  (`dl14/access.rs`), and every group additionally surfaces its own
  server-side `description` attribute. Group create/edit dialogs gained a
  Description field (the attribute is writable on ordinary groups).
- **Performance/scale guidance**: `deploy/server.toml.example` documents
  the enterprise tuning knobs verified in v1.10.5 (`thread_count`,
  `db_fs_type`, `trust_x_forward_for`, `KANIDM_*` env overlay), and
  `deploy/README.md` gained a "Performance & scale" section (token
  caching by applications, sizing, `/status` health checks, HA posture).

### Fixed

- **Usernames with dots rejected** (`m.mirzamohammadi`): the client-side
  username regex was stricter than the server. Kanidm's actual rule,
  verified in v1.10.5 (`server/lib/src/value.rs`,
  `INAME_RE = ^[a-z][a-z0-9-_\.]{0,63}$`), allows dots but requires the
  name to start with a letter and reserves `root`/`dn=token`. The
  validator now mirrors the server exactly.

- **Roles silently dropped after login** (`HTTP 403` on privileged
  actions despite correct group membership): `/v1/self` returns
  `WhoamiResponse {"youare": {"attrs": …}}` (proto/src/v1/mod.rs), not a
  bare entry — the client read `.attrs` off the wrapper, got `undefined`,
  and stored an empty role set. Identity/roles are now unwrapped via
  `Api.selfEntry()` in both the SSO and passkey paths, preferring the
  server's own live `memberof` (granted by `idm_acp_self_read`) with OIDC
  claims as fallback; the same fix repairs the profile page's group list.
  Regression tests use the real `youare` response shape.

- **Group-management 403s now explain Kanidm's permission tiers** instead
  of a bare error: `idm_group_admins` manages only ordinary groups (its
  builtin ACP `idm_acp_group_manage` excludes high-privilege groups);
  built-in `idm_*` role groups are `entry_managed_by: idm_admins` and
  editable only by `idm_admins`; system-level groups
  (`idm_high_privilege`, `idm_access_control_admins`, …) only by
  `idm_access_control_admins` / system admins (verified against
  `server/lib/src/migration_data/dl14/access.rs`).

- **Docker image pin used a nonexistent tag** — the compose file referenced
  `kanidm/server:v1.10.5`, but Docker Hub publishes Kanidm tags without a
  `v` prefix (`:1.10.5` exists, `:v1.10.5` returns HTTP 404), so
  `docker compose up` failed with "not found". The pin is now
  `kanidm/server:1.10.5`, and a regression test asserts the compose tag is
  always a concrete `X.Y.Z` release with no `v` prefix and no drifting
  channel.

### Changed

- **403 guidance tells the truth about read-only sessions.** When a write
  is denied while `Store.canWriteNow()` is false, the toast now leads with
  *"Your session is read-only … Unlock write access, then retry"* instead
  of suggesting missing role membership — that misdirection was the root
  of repeated "I'm in idm_people_admins but still get 403" confusion. The
  role/tier explanation is still shown when the write window is active.
- **UI RBAC gates aligned with the server's builtin ACPs.** The client used
  to treat `idm_admins` as an all-powerful role; the Kanidm 1.10 builtin
  ACPs grant it NO people/group/PII powers (its only builtin power is
  entry-managing the `idm_*` role groups). Gates now match the server:
  people ops → `idm_people_admins`; group create/edit/delete →
  `idm_group_admins`; member add/remove → `idm_group_admins` OR
  `idm_admins` (new `canEditGroupMembers`); managed-by →
  `idm_access_control_admins`; recycle bin → `idm_recycle_bin_admins`.
- **Audit page removed**: Kanidm 1.10 has no REST endpoint for reading
  audit events (verified: no audit route exists in `https/v1.rs`), so the
  page could only ever show an empty state. The dashboard now carries an
  "Audit logs" card pointing to the server's own log.
- **Invitations page and SCIM import modal removed**: neither has any
  Kanidm 1.10 REST surface; onboarding is covered by the credential-reset
  link flow (now also rendered as a QR code for handover to a phone).
- **Recycle bin is real**: lists soft-deleted entries via
  `GET /v1/recycle_bin` and revives by UUID via
  `POST /v1/recycle_bin/{id}/_revive` (both gated on
  `idm_recycle_bin_admins` — its own dedicated role; the old page was a
  501 stub with non-existent per-type restore/purge calls).
- **Sessions page is real**: shows the current session's `UserAuthToken`
  (`GET /v1/self/_uat` — id, issued/expiry, purpose) instead of a stubbed
  fake table; Kanidm 1.10 exposes no endpoint to list/revoke others.

### Fixed (earlier in this cycle)

- Blank white page after a successful sign-in with every `/v1` call
  returning 200: `index.html` mounts both `#login-root` and `#app-root`
  hidden, and `show('app')` was only invoked from the pre-login settings
  route — so on a fresh post-SSO page load, `route()`/`renderShell()`
  rendered the entire app into a root that never became visible. The
  existing DOM tests asserted content (which is present regardless of CSS
  classes), never visibility. `renderShell()` now reveals the shell, and a
  regression test pins `app-root` visible / `login-root` hidden after
  sign-in.

- SSO sign-in completed (token exchange 200) but every `/v1/*` call then
  failed with 401 "session expired": the SPA sent Kanidm's OIDC access
  token as a bearer to the management API. Verified against the v1.10.5
  source that `/v1` only accepts domain-key-signed tokens (UserAuthToken
  from `/v1/auth` or the web session, or service-account API tokens) — an
  OAuth2 client token can never authenticate there. SSO mode no longer
  stores or sends that bearer; REST calls now authenticate with the Kanidm
  web-session cookie created during the authorise journey (the same
  mechanism Kanidm's own UI uses, carried via `credentials:'include'`),
  and identity/roles are canonicalised from `/v1/self` with the id_token
  claims kept only as fallback. Passkey sign-in still uses its genuine
  UserAuthToken as a bearer.
- `index.html` meta CSP contained `frame-ancestors`, which is invalid in a
  `<meta>` element (Chrome logs an ignore-warning). Removed from the meta
  tag; the directive remains enforced via the HTTP header in the Caddy and
  nginx deploy configs (a test now pins delivery through the header).

- `setup.sh` TLS readiness check connected to `127.0.0.1:8443`, which can
  never match the certificate's hostname; it now waits against the real
  domain resolved to localhost (`curl --resolve`), in both quickstart-CA and
  public-certificate modes.
- `setup.sh` now conditionally emits `tls_trusted_ca_certs` in the rendered
  Caddyfile only when a local CA exists; deployments with publicly-trusted
  certificates no longer crash Caddy with a missing `/srv/tls/ca.pem`.
- `setup.sh` restarts containers on re-runs so re-rendered bind-mounted
  configs take effect.
- `bootstrap.sh` / `seed.sh` default `KANIDM_API_ORIGIN` is
  `https://<domain>:8443` and all curl calls connect via `--resolve
  <host>:<port>:127.0.0.1` (override with `KANIDM_RESOLVE_LOCAL=0`).
- Docs/Makefile invoke the bash scripts with `bash` (Ubuntu's `sh` is dash).
- SSO sign-in 404 ("route not found"): the SPA sent the browser to
  `/oauth2/authorize`, which does not exist in Kanidm. The browser-facing
  authorise entry is `/ui/oauth2` — exactly what Kanidm's discovery
  document publishes as `authorization_endpoint` (the similarly-named
  `/oauth2/authorise`, British spelling, is the machine/JSON endpoint and
  answers 400/401 without a login UI). Verified against the v1.10.5 source.
- Passkey sign-in 404: the previously guessed `/_session/passkey[/begin]`
  endpoints do not exist. Passkey login now uses Kanidm's real stepped
  `/v1/auth` protocol (init → begin "passkey" → cred); because `init`
  requires the account name, the login screen asks for it on a dedicated
  passkey step. Successful auth yields a standard Kanidm bearer token and
  roles come from `/v1/self`'s `memberof`.
- Passkey enrolment: removed calls to non-existent
  `/v1/credentials/webauthn[/begin]` and `/v1/people/<name>/webauthn[/begin]`.
  Self-service enrolment deep-links into Kanidm's audited credential
  manager (`/ui/update_credentials`); admins bootstrap other users with a
  one-time credential-reset link (service-desk flow) via
  `GET /v1/person/{id}/_credential/_update_intent/{ttl}` handed to the user
  as `<origin>/ui/reset?token=…`.
- The credential-reset intent was called with POST; Kanidm exposes that
  route as GET (upstream "TODO: this shouldn't be a get").
- The passkey-only toggle and dashboard stat read/wrote a
  `credential_type_min` attribute; the real schema attribute is
  `credential_type_minimum`.
- Blank white page when opening `/admin` without the trailing slash: the
  SPA's relative asset paths resolved outside `/admin/…` and 404'd on the
  Kanidm proxy. The rendered Caddyfile now answers `redir /admin /admin/
  308` (the nginx example already did).
- `bootstrap.sh` created the public OAuth2 client with an out-of-date
  request body (`oauth2_rs_name` attribute, no `attrs` envelope), which
  Kanidm rejects with HTTP 500 `InvalidEntryState`. Bodies now match the
  Kanidm 1.10 REST contract exactly (`{"attrs":{...}}` with `name`,
  `displayname`, `oauth2_rs_origin_landing`, `oauth2_strict_redirect_uri`),
  verified against the upstream source of v1.10.5.
- `bootstrap.sh` no longer PATCHes a hand-built `oauth2_rs_scope_map`
  value (wrong wire format); it uses the dedicated
  `POST /v1/oauth2/{rs}/_scopemap/{group}` endpoint per role group, which
  resolves group names server-side. The run is idempotent: an existing
  client is detected and converged instead of erroring.

### Changed

- Default OIDC scope now includes `groups`
  (`openid profile email groups`): without requesting it, Kanidm never
  emits the group SPNs Shenasa maps to UI roles, leaving signed-in admins
  with no permissions.

- Settings page connection test now queries the per-client OIDC discovery
  document (`/oauth2/openid/<client>/.well-known/openid-configuration`),
  which also validates that the OAuth2 client exists.

## 0.1.0 - 2026-08-05

Initial development snapshot (pre-public; never tagged).

### Added

- Static SPA admin UI for Kanidm (no frameworks, no build step, zero
  runtime dependencies).
- Sign-in with OIDC SSO (Authorization Code + PKCE S256, origin-root
  endpoints) and FIDO2/WebAuthn passkeys.
- RBAC-gated management of persons and groups (create/edit/soft-delete,
  memberships, nested groups, managed-by), PII gating.
- Dashboard with live stats and dependency-free inline SVG charts.
- User detail: reset-password (credential intents), passkey registration for
  users (interactive WebAuthn), passkey-only toggle with lockout protection,
  impersonation guidance.
- CSV import + CSV/JSON export, SCIM import modal; audit/invitations/
  recycle-bin/sessions pages with real API integration and clear
  not-mapped fallbacks per Kanidm version.
- Profile self-service (email edit gated by role, passkey registration,
  groups, auth method), settings page with connection test.
- Dependency-free QR encoder (byte mode, versions 1–10, ECC L/M,
  Reed–Solomon ECC, mask scoring) verified against a reference encoder.
- Deployment layer: docker-compose (Kanidm + Caddy), single-origin and
  two-domain topologies, nginx examples, `setup.sh`/`bootstrap.sh`/`seed.sh`,
  static UI container image.
- Tooling: dependency-free syntax lint, jsdom smoke tests, real-Kanidm
  integration test, CI (lint/test/image/integration/audit), Makefile.
- Documentation: README, deploy two-phase guide, SECURITY, CONTRIBUTING,
  OpenAPI reference, go-live checklist, MIT license.

[Unreleased]: https://github.com/mirzamohamadi/shenasa/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/mirzamohamadi/Shenasa/compare/v1.5.1...v1.6.0
[1.5.1]: https://github.com/mirzamohamadi/Shenasa/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/mirzamohamadi/Shenasa/compare/v1.3.0...v1.5.0
[1.1.0]: https://github.com/mirzamohamadi/shenasa/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/mirzamohamadi/shenasa/releases/tag/v1.0.0
