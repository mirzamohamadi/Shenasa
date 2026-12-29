# Shenasa 1.5.1 — Granular group permissions

## What changed

- Configure No access, Read only or Custom for users, groups, OAuth applications and service accounts.
- Search by name or UUID and choose all records, only selected records or all except selected records. Limit edits and recovery to a separate subset of visible records.
- Delegate email visibility, account expiry, display name edits, 15-minute recovery links, visible group members, account policy views and group description edits individually.
- Enable scoped reports and recycle-bin views, or limited views of domain information, the current session, profile and settings.
- Explicit exclusions override grants across delegated roles. Each operation must be allowed by a role covering the target. An exclusion from changes leaves read access intact.

## Upgrade from 1.5.0

Back up the role volume. Deploy the new access service and UI together, then restart the service. Existing rules without filters retain their prior directory scope. Do not roll back the service alone after creating scoped rules. Older versions do not enforce the new filters.

The configured administrator groups retain full panel access. Hiding a group does not hide its users. Direct Kanidm access remains subject to Kanidm permissions. SSO sign-in is still configured separately.

See the [Persian setup guide](https://github.com/mirzamohamadi/Shenasa/blob/v1.5.1/deploy/rbac/README.fa.md) for a Help Desk example.

## Verification

The local suite includes 88 smoke and UI checks plus two HTTP access-service tests. The scope tests use simulated identities. Verify real delegated sign-in and recovery with a test account before production.
