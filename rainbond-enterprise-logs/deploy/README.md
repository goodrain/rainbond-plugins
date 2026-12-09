# Logs component permissions

The managed Promtail collector uses a dedicated ServiceAccount to discover Pods
across the cluster. Its ClusterRole grants only core `pods` `list` and `watch`.
The current discovery configuration uses `role: pod`, without a namespace filter
or node metadata. It does not need `get`, Secrets, node access or write permissions.

The frontend uses its own ServiceAccount for the shared license gate. Its separate
ClusterRole grants only `get` on core ConfigMaps named `rbd-license-info`.
**This permission covers that name in any namespace and returns the whole object.**
The program requests only `rbd-system/rbd-license-info`, at startup and every
60 minutes. It needs no list/watch or write permissions. The collector and default
ServiceAccounts receive no license permissions.

1. Add all six YAML files as separate application Kubernetes resources through
   normal Rainbond resource management, creating ServiceAccounts, then
   ClusterRoles, then ClusterRoleBindings.
2. Merge `collector-service-account-attribute.json` into the collector's existing
   `component_k8s_attributes`, and `frontend-service-account-attribute.json` into
   the frontend's attributes. Preserve all other attributes and components.
3. Include these six resources and the existing `ConfigMap/promtail-config` in
   the release target's `snapshot_resource_allowlist`, keeping
   `snapshot_resource_normalize_metadata: true`. Preserve ConfigMap data and
   collector volume references; do not include a copy of the license ConfigMap.

Keep each binding subject's source namespace `rbd-plugins` explicit. The normal
market import rewrites it to the target team's namespace; an empty namespace
causes the subject to be dropped. Root metadata stays portable with only `name`.
Namespaced Role/RoleBinding resources also move to the target team's namespace,
so the normal package cannot use them to limit license access to `rbd-system`.

These fixed cluster resource names support one Logs plugin installation per
cluster. Check for collisions before installation; never overwrite another
installation's binding. Same-app upgrades reuse existing resource records and do
not reconcile changed rules or failed resources. This package requires a private
platform that permits ServiceAccount and cluster RBAC application resources.

Verify both installed service accounts and binding namespaces, the frontend's
licensed page, and the collector's unique DaemonSet and readiness through the
normal market installation flow. Preserve existing ConfigMaps, PVCs and node
positions, and keep old collectors stopped.
