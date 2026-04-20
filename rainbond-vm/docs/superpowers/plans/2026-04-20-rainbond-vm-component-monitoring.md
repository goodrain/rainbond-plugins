# Rainbond VM Component Monitoring Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a VM component monitoring tab through `OtherPage` with real Prometheus-backed data for resource and storage metrics.

**Architecture:** The backend adds a VM monitoring query endpoint that resolves component context into KubeVirt VM/VMI targets and returns normalized chart data by metric key. The frontend completes the plugin `OtherPage` registration, adds a component-level monitoring page under `pages/other`, and renders a native-style two-level chart layout using the plugin API.

**Tech Stack:** Go 1.24, client-go, net/http, Prometheus query API, React 16.8, Antd 5, react-intl-universal, existing plugin request helpers

---

## Chunk 1: Lock File Boundaries

### Task 1: Confirm the file split before code changes

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/httpapi/handlers.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/model/vm_monitor.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/service/vm_monitor.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/service/vm_monitor_test.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/httpapi/handlers_test.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/moudle.js`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/modules/other.js`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/other/index.js`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/other/index.less`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/api/index.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/zh-CN.json`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/en-US.json`

- [ ] **Step 1: Keep platform management in `content`**

Do not move the existing KubeVirt configuration page out of `pages/content/index.js`.

- [ ] **Step 2: Put component monitoring in `other`**

Implement the VM monitoring tab entirely under `modules/other.js` and `pages/other/index.js`.

## Chunk 2: Backend TDD For Real Monitoring Data

### Task 2: Add failing tests for metric query API behavior

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/model/vm_monitor.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/service/vm_monitor_test.go`

- [ ] **Step 1: Write a failing test for unsupported metric keys**

Add a backend service test that rejects an unknown `metric_key`.

- [ ] **Step 2: Run the targeted test and verify it fails**

Run: `go test ./internal/service -run TestVMMonitorRejectsUnknownMetricKey -v`
Expected: FAIL because the VM monitor service does not exist yet.

- [ ] **Step 3: Write a failing test for component label based query generation**

Add a test that verifies the first query path includes `kubernetes_vmi_label_service_alias="<service_alias>"`.

- [ ] **Step 4: Run the targeted test and verify it fails**

Run: `go test ./internal/service -run TestVMMonitorBuildsPrometheusQueryFromServiceAlias -v`
Expected: FAIL because query generation is not implemented yet.

- [ ] **Step 5: Write a failing test for normalized chart response**

Add a test that converts a Prometheus matrix response into the normalized `series` structure expected by the frontend.

- [ ] **Step 6: Run the targeted test and verify it fails**

Run: `go test ./internal/service -run TestVMMonitorNormalizesPrometheusMatrix -v`
Expected: FAIL because normalization is not implemented yet.

### Task 3: Implement the VM monitor service

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/service/vm_monitor.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/model/vm_monitor.go`

- [ ] **Step 1: Add request and response models**

Define request and normalized response structs for `metric_key`, time range, chart metadata, and series points.

- [ ] **Step 2: Implement metric key to PromQL mapping**

Support:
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

- [ ] **Step 3: Implement primary component-to-VM label query path**

Build PromQL using `kubernetes_vmi_label_service_alias`.

- [ ] **Step 4: Implement normalized series conversion**

Convert Prometheus matrix results into `series[].points`.

- [ ] **Step 5: Re-run targeted service tests and make them pass**

Run: `go test ./internal/service -run TestVMMonitor -v`
Expected: PASS

### Task 4: Add failing HTTP handler test and implement route

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/httpapi/handlers_test.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/httpapi/handlers.go`

- [ ] **Step 1: Write a failing handler test for query_range**

Add a test for `GET /api/v1/vm/monitor/query_range`.

- [ ] **Step 2: Run the targeted handler test and verify it fails**

Run: `go test ./internal/httpapi -run TestHandleVMMonitorQueryRange -v`
Expected: FAIL because the route is not registered yet.

- [ ] **Step 3: Implement the JSON handler and route registration**

Validate required query params and return normalized API responses.

- [ ] **Step 4: Re-run handler tests and make them pass**

Run: `go test ./internal/httpapi -v`
Expected: PASS

## Chunk 3: Frontend TDD For Component OtherPage

### Task 5: Complete `OtherPage` registration and add API client

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/moudle.js`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/modules/other.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/api/index.js`

- [ ] **Step 1: Register `addOtherPage(Other)` correctly**

Finish the plugin module registration without disturbing the existing root page.

- [ ] **Step 2: Add the VM monitor query client helper**

Create a request wrapper for `/api/v1/vm/monitor/query_range`.

- [ ] **Step 3: Build once to catch wiring issues early**

Run: `yarn build`
Expected: may fail later because `pages/other/index.js` is still missing, but import wiring should be checked.

### Task 6: Implement the component monitoring page

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/other/index.js`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pages/other/index.less`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/zh-CN.json`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/en-US.json`

- [ ] **Step 1: Add a VM-only page shell**

Show a clear empty state if the current component is not a VM or required context is missing.

- [ ] **Step 2: Add the native-style toolbar and group tabs**

Render:
- time range picker
- query button
- `资源监控`
- `存储监控`

- [ ] **Step 3: Add chart card configuration**

Define all 10 chart cards with title, unit, and `metric_key`.

- [ ] **Step 4: Implement data fetching and normalization for the page**

Load all cards for the active group and support per-card refresh.

- [ ] **Step 5: Add loading, empty, and error states**

Handle missing metrics per card without collapsing the whole page.

- [ ] **Step 6: Re-run the frontend build and make it pass**

Run: `yarn build`
Expected: PASS

## Chunk 4: Integration Verification

### Task 7: Run full verification and commit

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/...`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/...`

- [ ] **Step 1: Run full backend tests**

Run: `env GOCACHE=/tmp/rainbond-vm-go-test-cache /Users/zhangqihang/go/bin/go1.24.6 test ./...`
Expected: PASS

- [ ] **Step 2: Run backend vet**

Run: `env GOCACHE=/tmp/rainbond-vm-go-test-cache /Users/zhangqihang/go/bin/go1.24.6 vet ./...`
Expected: no output

- [ ] **Step 3: Run backend build**

Run: `env GOCACHE=/tmp/rainbond-vm-go-test-cache /Users/zhangqihang/go/bin/go1.24.6 build ./...`
Expected: success

- [ ] **Step 4: Run frontend build**

Run: `yarn build`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/internal/model/vm_monitor.go \
  backend/internal/service/vm_monitor.go \
  backend/internal/service/vm_monitor_test.go \
  backend/internal/httpapi/handlers.go \
  backend/internal/httpapi/handlers_test.go \
  ui/src/moudle.js \
  ui/src/modules/other.js \
  ui/src/pages/other/index.js \
  ui/src/pages/other/index.less \
  ui/src/api/index.js \
  ui/src/locales/zh-CN.json \
  ui/src/locales/en-US.json \
  docs/superpowers/specs/2026-04-20-rainbond-vm-component-monitoring-design.md \
  docs/superpowers/plans/2026-04-20-rainbond-vm-component-monitoring.md
git commit -m "feat: add vm component monitoring tab"
```
