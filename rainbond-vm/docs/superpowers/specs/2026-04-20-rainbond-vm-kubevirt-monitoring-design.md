# Rainbond VM KubeVirt Monitoring Integration Design

> **Superseded on 2026-08-12.** The `rainbond-operator` is now the only owner
> of `rbd-system/prometheus-config` and `rbd-monitor`. Do not restore the VM
> reconciler, ConfigMap mutation, or Pod deletion described below. KubeVirt
> metrics are discovered by the operator-managed static Prometheus config.

## 1. Background

`rainbond-vm` currently bootstraps and configures KubeVirt, but it does not connect KubeVirt VM metrics into the Rainbond monitoring stack.

The existing platform Prometheus instance is configured through the `rbd-system/prometheus-config` ConfigMap and is restarted operationally by deleting `rbd-monitor` pods. At the same time, KubeVirt already exposes VM runtime metrics such as CPU, memory, storage, and network through `virt-handler`.

Without an automatic bridge between these two systems:

- KubeVirt VM metrics are available in principle but not scraped by the platform monitor
- `rainbond-vm` cannot reliably query or visualize VM monitoring data later
- administrators must manually edit Prometheus configuration after plugin installation

## 2. Goals

- Automatically connect KubeVirt VM metrics into the existing Rainbond Prometheus stack.
- Let `rainbond-vm` manage only its own Prometheus scrape block without affecting unrelated monitor jobs.
- Apply Prometheus configuration only after KubeVirt is actually available.
- Restart `rbd-monitor` automatically after configuration changes by deleting its pods.
- Keep the behavior idempotent so repeated plugin restarts do not cause unnecessary monitor restarts.

## 3. Non-Goals

- No Prometheus hot-reload support in this iteration.
- No Grafana dashboard import in this iteration.
- No frontend monitoring page changes in this iteration.
- No direct scraping from the plugin backend itself.
- No migration of the existing monitor stack to ServiceMonitor or Prometheus Operator mode.

## 4. User Journey

1. An administrator installs or starts the `rainbond-vm` plugin backend.
2. The plugin continues to bootstrap `KubeVirt` and `CDI` as it does today.
3. A background monitoring reconciler waits until KubeVirt is actually available.
4. Once KubeVirt is ready, the reconciler checks `rbd-system/prometheus-config`.
5. If the KubeVirt scrape job is missing or outdated, the plugin updates only the managed block in `prometheus.yml`.
6. The plugin deletes pods selected by `name=rbd-monitor` in namespace `rbd-system`.
7. `rbd-monitor` restarts and begins scraping KubeVirt VM metrics.
8. Later monitoring queries can read `kubevirt_vmi_*` metrics from Prometheus without extra manual setup.

## 5. Chosen Approach

### 5.1 Recommended Model

Use a dedicated background reconciler in the plugin backend.

Why this approach:

- Prometheus integration is a long-lived cluster coordination concern, not a one-time HTTP action
- the plugin already runs background logic for CRD/bootstrap workflows
- reconciliation is safer than one-shot mutation because it can repair drift
- idempotent comparison avoids unnecessary restarts of `rbd-monitor`

### 5.2 Alternatives Considered

1. One-shot initialization after plugin startup
   - simpler, but cannot repair later drift
2. Manual API/button to enable monitoring
   - safer operationally, but adds friction and does not match the desired automatic flow
3. Direct metric proxying from plugin backend
   - bypasses the existing Prometheus architecture and duplicates monitoring responsibilities

## 6. Readiness Gate

The reconciler must not update Prometheus configuration merely because the plugin process is alive.

Configuration is allowed only when all of the following are true:

- `kubevirts.kubevirt.io` CRD exists
- `cdis.cdi.kubevirt.io` CRD exists
- `KubeVirt` CR exists
- `CDI` CR exists
- KubeVirt is available

KubeVirt availability is determined by either:

- `status.phase == "Deployed"`
- or a condition with `type=Available` and `status=True`

This keeps Prometheus from scraping incomplete or failing targets too early.

## 7. Prometheus Integration Design

### 7.1 Managed Config Scope

`rainbond-vm` manages only one bounded block inside `prometheus.yml`.

The managed section is wrapped with explicit markers:

- `# BEGIN rainbond-vm managed`
- `# END rainbond-vm managed`

Only the contents between these markers are created or replaced by the plugin. All existing jobs such as `rbdapi`, `cadvisor`, `nodes`, and `node-exporter` remain untouched.

### 7.2 Scrape Target

The plugin scrapes `virt-handler`, because KubeVirt VM runtime metrics such as:

- `kubevirt_vmi_cpu_usage_seconds_total`
- `kubevirt_vmi_memory_*`
- `kubevirt_vmi_storage_*`
- `kubevirt_vmi_network_*`

are exposed from `virt-handler`.

`virt-handler` serves metrics on:

- HTTPS
- path `/metrics`
- port `8443`

### 7.3 Discovery Strategy

Use Kubernetes pod service discovery with relabeling.

Keep only pods that match:

- namespace `rbd-plugins`
- label `kubevirt.io=virt-handler`
- phase `Running`
- container port name `metrics`

This is more robust than hard-coding pod IPs and does not require a platform-specific static target list.

### 7.4 Expected Managed Job

The reconciler renders a managed scrape block equivalent to:

```yaml
# BEGIN rainbond-vm managed
- job_name: kubevirt-vm
  scrape_interval: 15s
  scrape_timeout: 10s
  metrics_path: /metrics
  scheme: https
  kubernetes_sd_configs:
    - role: pod
  bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token
  tls_config:
    ca_file: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
    insecure_skip_verify: true
  relabel_configs:
    - source_labels: [__meta_kubernetes_namespace]
      regex: rbd-plugins
      action: keep
    - source_labels: [__meta_kubernetes_pod_label_kubevirt_io]
      regex: virt-handler
      action: keep
    - source_labels: [__meta_kubernetes_pod_phase]
      regex: Running
      action: keep
    - source_labels: [__meta_kubernetes_pod_container_port_name]
      regex: metrics
      action: keep
# END rainbond-vm managed
```

The TLS and service-account access model intentionally follows the same style already used by existing cluster scrape jobs in the current monitor configuration.

## 8. Restart Strategy

After a real configuration change, the plugin applies the operationally approved restart action:

`kubectl delete pod -l name=rbd-monitor -n rbd-system`

Implementation should not shell out to `kubectl`. Instead, the backend should use Kubernetes client-go to:

- list pods in namespace `rbd-system`
- filter by label selector `name=rbd-monitor`
- delete the selected pods

This keeps the plugin image independent from `kubectl` availability and aligns with the rest of the backend's client-go based architecture.

No restart is triggered if the managed Prometheus block is already identical to the desired state.

## 9. Backend Structure

### 9.1 Existing Responsibilities To Keep

- `internal/watcher`
  - continue to bootstrap `KubeVirt` and `CDI`
- `internal/service`
  - continue to serve configuration and install status APIs

### 9.2 New Module

Add a dedicated reconciler package, for example:

- `backend/internal/reconciler/prometheus_config.go`
- `backend/internal/reconciler/prometheus_config_test.go`

This reconciler is responsible for:

- checking KubeVirt readiness
- reading `rbd-system/prometheus-config`
- rendering the managed Prometheus block
- updating the ConfigMap only when needed
- deleting `rbd-monitor` pods after a real change

### 9.3 Client Extension

The current Kubernetes client bundle only exposes:

- CRD client
- dynamic client

Extend it with a typed Kubernetes client so the reconciler can operate on:

- ConfigMaps
- Pods

### 9.4 Startup Wiring

In `cmd/plugin/main.go`, start the Prometheus reconciler in a separate goroutine alongside the existing CRD watcher.

The reconciler runs on a periodic loop, for example every 30s or 1m, and shares the same shutdown context as the rest of the backend.

## 10. Data Flow

1. Plugin backend starts.
2. CRD watcher ensures `KubeVirt` and `CDI`.
3. Prometheus reconciler polls current install and KubeVirt status.
4. If readiness gate fails, it exits the current cycle without changes.
5. If readiness gate passes, it loads `rbd-system/prometheus-config`.
6. It replaces or inserts the `rainbond-vm` managed block in `prometheus.yml`.
7. If the rendered result differs from the existing configuration, it updates the ConfigMap.
8. It deletes pods matching `name=rbd-monitor` in `rbd-system`.
9. Prometheus restarts and begins scraping `virt-handler`.

## 11. Risks and Mitigations

- Risk: Prometheus config corruption from broad text replacement
  - Mitigation: restrict mutation to an explicitly marked managed block
- Risk: monitor restart loops on every plugin cycle
  - Mitigation: restart only when the rendered configuration actually changes
- Risk: KubeVirt targets are scraped before they are usable
  - Mitigation: gate configuration updates on KubeVirt readiness, not backend liveness
- Risk: label selector for `rbd-monitor` changes in the future
  - Mitigation: centralize the selector as a small config constant
- Risk: `virt-handler` certificate validation fails in the current platform Prometheus runtime
  - Mitigation: align initial TLS behavior with existing cluster scrape jobs using service account CA plus `insecure_skip_verify: true`

## 12. Testing Strategy

### 12.1 Unit Tests

- readiness gate returns false when CRDs or CRs are missing
- readiness gate returns true when KubeVirt is `Deployed` or `Available=True`
- managed block is inserted when missing
- managed block is replaced when outdated
- unrelated Prometheus jobs remain unchanged
- no ConfigMap update occurs when the desired configuration already matches
- `rbd-monitor` pods are deleted only after a real ConfigMap update

### 12.2 Integration Expectations

- start plugin backend in a cluster with KubeVirt installed
- confirm `rbd-system/prometheus-config` contains the `kubevirt-vm` job
- confirm `rbd-monitor` pods are recreated after the update
- confirm Prometheus can query `kubevirt_vmi_cpu_usage_seconds_total`

## 13. Implementation Scope

Backend-only changes under `rainbond-vm/backend`:

- extend Kubernetes client bundle with typed core client
- add Prometheus config reconciler
- wire reconciler startup in `cmd/plugin/main.go`
- add unit tests for config rendering and restart conditions

No UI work is included in this design.
