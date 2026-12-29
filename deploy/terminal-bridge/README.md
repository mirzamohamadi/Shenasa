# Shenasa OS Terminal Bridge (Optional Sidecar)

This optional container provides a **hardened WebSocket shell bridge** for the
**Console → OS Terminal (WSS Bridge)** tab in Shenasa.

## Security model

- **Disabled by default** — never started unless you explicitly include
  `terminal-bridge/docker-compose.terminal.yml`.
- **Kanidm-verified authentication** — every WebSocket session must present a
  valid Kanidm Bearer token or web-session cookie; the bridge verifies it live
  against `GET /v1/self` and requires membership in `REQUIRED_ROLES`
  (`system_admins,idm_admins` by default).
- **Origin enforcement** — rejects WebSocket handshakes whose `Origin` header
  is not listed in `ALLOWED_ORIGINS`.
- **Isolated non-root container** — runs as unprivileged `termuser` with
  `cap_drop: [ALL]` and `no-new-privileges:true`.
- **Audit logging & idle timeout** — emits JSON session events to stdout and
  terminates idle shells after `IDLE_TIMEOUT_SEC` (default 600s).

## Caddy reverse-proxy snippet

Add inside your `https://SHENASA_DOMAIN` vhost (before `@admin`):

```caddyfile
@terminal path /admin/terminal/ws
handle @terminal {
    reverse_proxy terminal-bridge:8085
}
```
