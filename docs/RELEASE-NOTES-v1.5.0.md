# Shenasa 1.5.0 — Group-based access and account policies

This release brings the changes since 1.3.0 together in one upgrade.

## For administrators

- **Shenasa access** maps Kanidm group SPNs to named roles. Combine read-only views of users, groups, OAuth applications and service accounts. Delegate 15-minute recovery links separately. Kanidm permissions still apply.
- **Policies** lists account-policy groups. Edit credential requirements, session and privilege expiry, password length, POSIX fallback, search limits and WebAuthn attestation settings. Review changes before copying saved settings to another group. Copies are independent. Unspecified fields stay unchanged.
- The intervening 1.4 work adds console and optional terminal integration, service-account management, SSH and POSIX administration, session tools and Kanidm 1.12 features. See CHANGELOG.md for the full history.

## Deployment and migration

1. Back up the current deployment and test the upgrade in staging. Existing static deployments keep their prior authorization model until the optional access service is explicitly enabled.
2. For same-origin Caddy deployments, configure deploy/rbac/compose.yml, the Caddy fragment and the UI flag as described in deploy/rbac/README.fa.md. Use full group SPNs in ADMIN_GROUPS. Persist the role volume and retain a tested administrator account. Do not expose a parallel management API or terminal bridge to delegated users.
3. In Shenasa access choose a group, name its role and select permissions. For Help Desk, start with View Users. Add recovery links only where required. Configure the OAuth scope map separately if the group needs SSO. Removing a role does not revoke OAuth sign-in.
4. Two-domain Caddy and nginx templates now route SCIM requests. The optional access service example targets single-origin Caddy only.

## Verification and limits

87 local checks and one HTTP access-service test passed. The core API integration suite ran against Kanidm 1.10.5, 1.11.0 and 1.12.4. The preview verified administrator recognition on 1.12.4. Delegated HTTP tests use a simulated identity provider. Verify a real delegated sign-in and recovery flow in staging before production.

Policy copies use multiple requests. Review the destination after any partial failure. Group mappings follow names, so remove stale rules before reusing a group name. The optional terminal service has its own authorization requirements.
