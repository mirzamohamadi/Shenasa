# Shenasa 1.6.0 — Native Kanidm navigation and Glass UI

## Highlights

- Map full Kanidm group SPNs to navigation sections in optional native mode. Users without a matching role see an explicit no-role view.
- Keep the existing access-service editor and scoped roles, with native navigation fallback during service outages.
- Refresh the signed-in identity and handle direct navigation. Static deployments keep RBAC opt-in.
- Updated light, dark and mobile layouts with local glass effects, keyboard focus indicators and reduced-transparency support.

## Upgrading from 1.5.1

Deploy the static files together. Preserve your API URL, redirect URI and role data. The new public js/shenasa-config.js override loads before js/config.js. Its examples are commented out. Use only public settings.

**Native navigation controls menus. Kanidm ACPs enforce data access.** Existing service filters are not automatically migrated. Validate equivalent Kanidm permissions before switching. A proxy that still requires the access service can block management requests during an outage.

[Role configuration](https://github.com/mirzamohamadi/Shenasa/blob/v1.6.0/deploy/rbac/README.md) · [Persian upgrade guide](https://github.com/mirzamohamadi/Shenasa/blob/v1.6.0/docs/UPGRADE-RBAC.fa.md)

[Desktop preview](https://github.com/mirzamohamadi/Shenasa/blob/v1.6.0/docs/preview-native/shenasa-native.png) · [Mobile dark mode](https://github.com/mirzamohamadi/Shenasa/blob/v1.6.0/docs/preview-native/shenasa-dark.png)
