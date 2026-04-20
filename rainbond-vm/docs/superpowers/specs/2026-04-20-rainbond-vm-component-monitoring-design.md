# Rainbond VM Component Monitoring Design

## 1. Background

`rainbond-vm` currently provides a platform-level management page under `content`, which is the correct place for KubeVirt install status and cluster-wide VM capability configuration.

The next missing capability is component-level VM monitoring inside the Rainbond component drawer. In `rainbond-ui`, ordinary components already have a native monitoring tab with a familiar layout:

- top time-range filter
- second-level monitor groups
- two-column chart cards

VM components are currently excluded from the native monitor tab in the host app, so the plugin must supply a VM-specific monitoring tab through `OtherPage`.

At the same time, the plugin backend now already ensures that Prometheus scrapes KubeVirt VM metrics, so the next step is to expose those metrics through a plugin API and render them in a component drawer tab.

## 2. Goals

- Add a component-drawer monitoring tab for VM components through `OtherPage`.
- Keep the platform management page in `content` unchanged in responsibility.
- Make the monitoring tab visually close to the native Rainbond component monitor experience.
- Use real Prometheus-backed data in the first version.
- Let the backend resolve component context into the target VM or VMI instead of making the frontend guess names.

## 3. Non-Goals

- No change to the platform root page navigation for VM management.
- No reuse of the full DVA-based native monitor implementation inside the plugin.
- No performance analysis or business monitor tabs in the first version.
- No automatic chart editing, sorting, or custom PromQL authoring in the first version.
- No Grafana iframe embedding.

## 4. User Journey

1. A user opens a VM component in the Rainbond component drawer.
2. The plugin contributes a new component-level tab through `OtherPage`.
3. The user enters the `监控` tab.
4. The page shows:
   - a time-range picker
   - a query button
   - second-level groups:
     - `资源监控`
     - `存储监控`
5. The user queries data for a selected time range.
6. The plugin backend resolves the current component into the correct KubeVirt VM or VMI target.
7. The page renders real monitoring charts from Prometheus-backed data.

## 5. Chosen Frontend Integration

### 5.1 Recommended Model

Use `OtherPage` as the component-drawer entry point and keep `content` as the platform management page.

This means:

- `content/index.js`
  - continues to own install status and KubeVirt configuration
- `other/index.js`
  - becomes the VM component monitoring page

### 5.2 Why This Is Preferred

- It matches the plugin system’s intended split between root page and component/application side pages.
- It aligns with the user requirement that the monitor appears as a component drawer tab.
- It avoids mixing platform-wide KubeVirt admin tasks with per-component VM runtime monitoring.
- It keeps future feature expansion clear:
  - platform config stays in `content`
  - component runtime features stay in `other`

## 6. UI Structure

### 6.1 Registration

The plugin should register both:

- `setRootPage(App)`
- `addOtherPage(Other)`

The current incomplete `addOtherPage` wiring in `ui/src/moudle.js` should be finished and connected to:

- `ui/src/modules/other.js`
- `ui/src/pages/other/index.js`

### 6.2 Page Layout

The `OtherPage` monitoring layout should mirror the native component monitoring style:

- top toolbar
  - time-range picker
  - query button
- second-level menu
  - `资源监控`
  - `存储监控`
- chart area
  - two-column responsive card grid
  - card title
  - per-card refresh action
  - empty and loading states per chart

### 6.3 Chart Groups

#### Resource Monitoring

- CPU usage
- memory usage
- inbound traffic
- outbound traffic

#### Storage Monitoring

- storage read traffic
- storage write traffic
- read IOPS
- write IOPS
- filesystem used bytes
- filesystem usage percent

This gives a useful first version without introducing a third group for more advanced guest metrics yet.

## 7. Backend API Design

### 7.1 Endpoint

Add a plugin API endpoint:

- `GET /api/v1/vm/monitor/query_range`

### 7.2 Request Parameters

The frontend sends only component context plus query controls:

- `team_name`
- `region_name`
- `service_alias`
- `metric_key`
- `start`
- `end`
- `step`

The frontend does **not** send:

- PromQL
- VM name
- VMI name

### 7.3 Metric Keys

Supported keys in the first version:

- `cpu_usage`
- `memory_used`
- `network_receive`
- `network_transmit`
- `storage_read_bytes`
- `storage_write_bytes`
- `storage_read_iops`
- `storage_write_iops`
- `filesystem_used_bytes`
- `filesystem_usage_percent`

### 7.4 Response Shape

The backend should normalize Prometheus results into a chart-friendly response:

```json
{
  "metric_key": "cpu_usage",
  "title": "CPU使用量",
  "unit": "cores",
  "series": [
    {
      "name": "demo-2048",
      "points": [
        [1713582000, 0.12],
        [1713582060, 0.15]
      ]
    }
  ]
}
```

This keeps the frontend rendering simple and avoids exposing raw Prometheus response shape to UI code.

## 8. Component-To-VM Resolution

### 8.1 Chosen Strategy

Resolve the target VM or VMI on the backend.

This is the approved option because the frontend should not guess VM names.

### 8.2 Resolution Inputs

The backend starts from:

- `service_alias`
- team and region context

### 8.3 Why This Works

Rainbond already writes stable component metadata into KubeVirt resources:

- VM name is derived from Rainbond workload naming
- VM labels include:
  - `service_alias`
  - `service_id`
  - `tenant_name`
  - `tenant_id`
  - `app_id`
  - `rainbond_app`
- KubeVirt VM labels also include:
  - `kubevirt.io/domain`

KubeVirt metrics expose VMI labels as Prometheus labels using the `kubernetes_vmi_label_*` format.

### 8.4 Query Strategy

The backend should resolve metrics in two phases:

1. Primary strategy:
   - query directly by component-derived Prometheus labels such as:
     - `kubernetes_vmi_label_service_alias="<service_alias>"`
2. Fallback strategy:
   - query Kubernetes for the matching VM using `service_alias`
   - resolve the real VM or VMI name
   - retry with a stricter `name="<resolved_vm_name>"` filter

This keeps the API stable even if some clusters expose slightly different naming details.

## 9. PromQL Strategy

The backend owns the PromQL templates for each metric key.

### 9.1 Resource Monitoring PromQL

- CPU usage:
  - `sum(rate(kubevirt_vmi_cpu_usage_seconds_total{...}[5m]))`
- memory used:
  - prefer `vmi:kubevirt_vmi_memory_used_bytes:sum{...}`
  - fallback to base metrics if needed
- inbound traffic:
  - `sum(rate(kubevirt_vmi_network_receive_bytes_total{...}[5m])) by (interface)`
- outbound traffic:
  - `sum(rate(kubevirt_vmi_network_transmit_bytes_total{...}[5m])) by (interface)`

### 9.2 Storage Monitoring PromQL

- read traffic:
  - `sum(rate(kubevirt_vmi_storage_read_traffic_bytes_total{...}[5m])) by (drive)`
- write traffic:
  - `sum(rate(kubevirt_vmi_storage_write_traffic_bytes_total{...}[5m])) by (drive)`
- read IOPS:
  - `sum(rate(kubevirt_vmi_storage_iops_read_total{...}[5m])) by (drive)`
- write IOPS:
  - `sum(rate(kubevirt_vmi_storage_iops_write_total{...}[5m])) by (drive)`
- filesystem used bytes:
  - `kubevirt_vmi_filesystem_used_bytes{...}`
- filesystem usage percent:
  - `100 * kubevirt_vmi_filesystem_used_bytes{...} / kubevirt_vmi_filesystem_capacity_bytes{...}`

## 10. Frontend Data Flow

1. `OtherPage` receives component context from the host plugin runtime.
2. It verifies the current component is a VM-capable component.
3. It stores the selected time range and active monitor group.
4. On query, it requests each chart through the plugin backend using `metric_key`.
5. The backend resolves the VM target and returns normalized chart data.
6. The page renders those series in chart cards.
7. Clicking a single-card refresh re-queries only that metric key.

No automatic polling is required in the first version.

## 11. Files Expected To Change

Frontend:

- `ui/src/moudle.js`
- `ui/src/modules/other.js`
- `ui/src/pages/other/index.js`
- `ui/src/pages/other/index.less`
- `ui/src/api/index.js`
- `ui/src/locales/zh-CN.json`
- `ui/src/locales/en-US.json`

Backend:

- `backend/internal/model/...`
- `backend/internal/service/...`
- `backend/internal/httpapi/handlers.go`
- `backend/internal/httpapi/handlers_test.go`

Possibly:

- `backend/cmd/plugin/main.go`
- `backend/README.md`

## 12. Risks and Mitigations

- Risk: plugin `OtherPage` props differ from assumptions
  - Mitigation: guard for missing context and fail with a clear empty/error state
- Risk: component alias does not directly match all Prometheus labels in some clusters
  - Mitigation: backend fallback resolution through Kubernetes object lookup
- Risk: copying too much native monitor implementation creates maintenance burden
  - Mitigation: reuse layout ideas, not the full old DVA-based monitor stack
- Risk: chart count feels heavy
  - Mitigation: split into `资源监控` and `存储监控` groups
- Risk: some metrics are missing for a VM or guest agent
  - Mitigation: show per-card empty state rather than failing the whole page

## 13. Testing Strategy

Backend:

- unit test metric key to PromQL mapping
- unit test component-to-VM resolution
- unit test `/api/v1/vm/monitor/query_range`

Frontend:

- verify `OtherPage` is registered and renders in component context
- verify the VM monitoring page renders two groups and all expected cards
- verify time-range query triggers real API calls
- verify empty/error states are displayed correctly
- run `yarn build`
