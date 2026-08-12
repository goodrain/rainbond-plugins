# Rainbond VM KubeVirt Monitoring Implementation Plan

> **Superseded on 2026-08-12.** The `rainbond-operator` owns monitor
> configuration and lifecycle. This plan must not be used to restore the VM
> Prometheus reconciler or delete `rbd-monitor` Pods.

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically add KubeVirt VM scraping to the platform Prometheus configuration and restart `rbd-monitor` only when the managed scrape block changes.

**Architecture:** Extend the backend with a dedicated Prometheus reconciler that waits for KubeVirt readiness, updates only a bounded managed block inside `rbd-system/prometheus-config`, and deletes pods matching `name=rbd-monitor` after a real config update. Reuse existing install-status and KubeVirt-status services for readiness decisions instead of introducing a new API layer.

**Tech Stack:** Go 1.24, client-go typed and dynamic clients, apiextensions client, net/http, unstructured helpers, backend unit tests

---

## Chunk 1: Plan The Backend File Boundaries

### Task 1: Lock the files and responsibilities before code changes

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/kube/client.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/reconciler/prometheus_config.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/reconciler/prometheus_config_test.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/cmd/plugin/main.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/config/config.go`

- [ ] **Step 1: Confirm file split**

Keep Kubernetes client construction in `internal/kube/client.go`, constants in `internal/config/config.go`, the long-running monitor sync loop in `internal/reconciler/prometheus_config.go`, and startup wiring in `cmd/plugin/main.go`.

- [ ] **Step 2: Confirm no HTTP API changes**

Do not add new handlers or routes. This feature is backend background coordination only.

## Chunk 2: Add Failing Reconciler Tests First

### Task 2: Write failing tests for readiness gating and managed block rendering

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/reconciler/prometheus_config_test.go`

- [ ] **Step 1: Write a failing test for readiness rejection**

Add a test that builds the reconciler with KubeVirt not ready and asserts the reconcile pass does not update the ConfigMap or request pod deletion.

- [ ] **Step 2: Run the targeted test and verify it fails**

Run: `go test ./internal/reconciler -run TestReconcileSkipsWhenKubeVirtNotReady -v`
Expected: FAIL because the reconciler package or symbols do not exist yet.

- [ ] **Step 3: Write a failing test for managed block insertion**

Add a test where `prometheus.yml` lacks the `rainbond-vm` managed section and verify reconcile inserts the `kubevirt-vm` scrape job.

- [ ] **Step 4: Run the targeted test and verify it fails**

Run: `go test ./internal/reconciler -run TestReconcileInsertsManagedBlock -v`
Expected: FAIL because implementation is still missing.

- [ ] **Step 5: Write a failing test for idempotent no-op behavior**

Add a test where the ConfigMap already matches the desired managed block and assert no ConfigMap update and no pod deletion occur.

- [ ] **Step 6: Run the targeted test and verify it fails**

Run: `go test ./internal/reconciler -run TestReconcileDoesNotRestartMonitorWhenConfigMatches -v`
Expected: FAIL because reconciliation behavior is not implemented yet.

- [ ] **Step 7: Write a failing test for restart after real change**

Add a test that verifies pod deletion for label selector `name=rbd-monitor` only happens after a real ConfigMap mutation.

- [ ] **Step 8: Run the targeted test and verify it fails**

Run: `go test ./internal/reconciler -run TestReconcileDeletesMonitorPodsAfterConfigUpdate -v`
Expected: FAIL because restart logic is not implemented yet.

## Chunk 3: Implement The Minimal Reconciler

### Task 3: Add typed Kubernetes client support

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/kube/client.go`

- [ ] **Step 1: Add a typed Kubernetes client to the client bundle**

Extend `Clients` with a core typed client so the backend can work with ConfigMaps and Pods.

- [ ] **Step 2: Re-run the reconciler tests**

Run: `go test ./internal/reconciler -run TestReconcileSkipsWhenKubeVirtNotReady -v`
Expected: FAIL later in the flow because the reconciler itself is still missing, but client construction should compile.

### Task 4: Implement readiness evaluation and managed block synchronization

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/reconciler/prometheus_config.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/config/config.go`

- [ ] **Step 1: Implement readiness helpers**

Read install status and KubeVirt config using existing services and allow sync only when CRDs, CRs, and KubeVirt availability conditions are satisfied.

- [ ] **Step 2: Implement managed block rendering**

Render the fixed `kubevirt-vm` scrape job wrapped with `# BEGIN rainbond-vm managed` and `# END rainbond-vm managed`.

- [ ] **Step 3: Implement bounded Prometheus config mutation**

Replace only the managed block inside `prometheus.yml`, preserving all unrelated jobs and formatting outside the markers.

- [ ] **Step 4: Implement minimal restart trigger**

After a real ConfigMap update, delete pods in namespace `rbd-system` with label selector `name=rbd-monitor`.

- [ ] **Step 5: Re-run the reconciler package tests and make them pass**

Run: `go test ./internal/reconciler -v`
Expected: PASS

## Chunk 4: Wire The Background Loop

### Task 5: Start the reconciler from plugin main

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/cmd/plugin/main.go`

- [ ] **Step 1: Construct the Prometheus reconciler in startup**

Build it using the typed client, existing services, and logger.

- [ ] **Step 2: Start the periodic loop with shared context**

Run the reconciler in its own goroutine alongside the CRD watcher and stop it with the same shutdown context.

- [ ] **Step 3: Re-run targeted startup-related tests if needed**

Run: `go test ./... -run Test.* -v`
Expected: PASS for the updated packages.

## Chunk 5: Verify The Backend End To End

### Task 6: Run required verification commands

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/...`

- [ ] **Step 1: Run focused backend tests**

Run: `go test ./internal/reconciler ./internal/service ./internal/watcher ./pkg/server -v`
Expected: PASS

- [ ] **Step 2: Run full backend test suite**

Run: `go test ./...`
Expected: PASS

- [ ] **Step 3: Run vet**

Run: `go vet ./...`
Expected: no output

- [ ] **Step 4: Run build**

Run: `go build ./...`
Expected: success with no compilation errors

- [ ] **Step 5: Commit**

```bash
git add backend/internal/kube/client.go \
  backend/internal/config/config.go \
  backend/internal/reconciler/prometheus_config.go \
  backend/internal/reconciler/prometheus_config_test.go \
  backend/cmd/plugin/main.go \
  docs/superpowers/plans/2026-04-20-rainbond-vm-kubevirt-monitoring.md
git commit -m "feat: sync kubevirt monitoring to prometheus"
```
