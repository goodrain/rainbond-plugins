# Collector pod discovery

The managed Promtail collector uses a dedicated ServiceAccount to discover Pods
across the cluster. Its ClusterRole grants only core `pods` `list` and `watch`.
The current discovery configuration uses `role: pod`, without a namespace filter
or node metadata. It does not need `get`, Secrets, node access or write permissions.

1. Add the three YAML files as separate application Kubernetes resources through
   normal Rainbond resource management, in ServiceAccount, ClusterRole,
   ClusterRoleBinding order.
2. Merge `collector-service-account-attribute.json` into the collector's existing
   `component_k8s_attributes`; preserve all other attributes and components.
3. Include these three resources and the existing `ConfigMap/promtail-config` in
   the release target's `snapshot_resource_allowlist`, keeping
   `snapshot_resource_normalize_metadata: true`. Preserve ConfigMap data and
   collector volume references.

Keep the binding subject's source namespace `rbd-plugins` explicit. The normal
market import rewrites it to the target team's namespace; an empty namespace
causes the subject to be dropped. Root metadata stays portable with only `name`.

These fixed cluster resource names support one Logs plugin installation per
cluster. Check for collisions before installation; never overwrite another
installation's binding. Same-app upgrades reuse existing resource records and do
not reconcile changed rules or failed resources. This package requires a private
platform that permits ServiceAccount and cluster RBAC application resources.

Verify the installed collector's service account, binding namespace, unique
DaemonSet and readiness through the normal market installation flow. Preserve
existing ConfigMaps, PVCs and node positions, and keep old collectors stopped.
