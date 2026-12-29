# Shenasa RBAC

Kanidm enforces directory permissions for every request. Menu visibility is a user preference for navigation. A hidden column, link or record in a browser does not restrict the API. Apply receiver, target, searchable attributes, modification permissions and operation restrictions in Kanidm before enabling a role. Test with representative accounts in staging.

## Native mode for HAProxy, Caddy or nginx

Serve the static UI and route Kanidm paths to Kanidm. Use the existing OAuth public client with authorization code, PKCE and the groups scope. Keep the existing session and cookie forwarding. Mount the following public override at js/shenasa-config.js relative to index.html. Replace all example domains with the actual group SPNs from /v1/self. The shipped override contains a commented example and leaves RBAC off.

    window.SHENASA_RBAC = true;
    window.SHENASA_RBAC_CONFIG = {
      rbacMode: 'kanidm-native',
      adminGroups: ['idm_admins@example.org'],
      groupRoles: {
        'idm_service_desk@example.org': {role:'Help desk', sections:['users','profile']},
        'idm_people_pii_read@example.org': {role:'HR', sections:['users']},
        'branch_admins@example.org': {role:'Branch', sections:['users','groups']}
      }
    };

The app reads live youare.attrs.memberof on each route. Absent membership information can fall back to the signed-in SSO groups claim. An explicit empty list wins over claims. HTTP 401/403 from self does not use a cached claim. Exact full SPNs match case-insensitively. Matching roles combine their sections. Unknown sections are ignored. No match shows My access with refresh and sign-out. Admin groups open the console. The service-only rule editor requires the service.

Available sections are users, groups, apps, svcaccounts (alias services), policies, reports, recycle, system, sessions, profile and settings. Existing page controls may depend on the built-in Kanidm roles. Adding a group to this file never grants directory rights. The override is public and deliberately excluded from URL and Settings overrides.

## Access service for single-origin installations

Keep the existing Caddyfile.fragment and compose.yml, or equivalent nginx auth_request routing. Use rbacMode 'access-service' and mirror ADMIN_GROUPS into adminGroups for fallback. The server environment is private to the server. Enabling SHENASA_RBAC alone selects this mode for compatibility. The service uses access.json and retains its scoped views and editor. Valid responses including empty roles are authoritative for the UI. A service error, malformed response or 4.5 second timeout switches navigation to the native map for that route. Rules and field filters in access.json are not replicated automatically. The next navigation retries the service.

A proxy still running forward_auth /check can reject management requests while the sidecar is offline. The browser cannot restore that upstream route. For independent operation use native mode with direct Kanidm routing after validating the equivalent ACPs. Keep the terminal bridge separately authorized.

## Role examples

- Help desk — map the service desk group to Users. Confirm which recovery operations the deployed Kanidm version permits. Limit the ACP target to managed people and exclude privileged accounts.
- HR — use a dedicated receiver group for HR. Allow only the required search attributes on the intended population. Review other inherited permissions before using a broad PII reader group. Test that writes are refused.
- Branch administrators — use a branch-specific receiver group. Define a target filter for the branch using authoritative attributes or supported dynamic group membership. Limit present and removed attributes independently. Review any broader group memberships that also grant access.

Validate the expected attributes, target population and denied operations with a staging Kanidm account. A user with full Kanidm permissions retains them irrespective of this menu configuration.
