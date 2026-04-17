# Rainbond VM Plugin Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Rainbond VM plugin with a Go backend that bootstraps KubeVirt/CDI resources and a platform page that edits controlled KubeVirt configuration.

**Architecture:** The backend extends the Rainbond plugin template so it can serve embedded frontend assets and HTTP APIs from a single process. The frontend is copied from the enterprise base template and reduced to one platform-level root page that talks to the backend through the Rainbond proxy path.

**Tech Stack:** Go 1.24, client-go, apiextensions client, net/http, embedded static assets, React 16.8, Antd 5, webpack

---

## Chunk 1: Project Scaffolding

### Task 1: Create the project skeleton from existing plugin templates

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/...`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/...`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/go.mod`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/package.json`

- [ ] **Step 1: Copy backend template**

Run: copy `rainbond-plugin-template` into `rainbond-vm/backend`

- [ ] **Step 2: Copy frontend template**

Run: copy `rainbond-enterprise-base` into `rainbond-vm/ui`

- [ ] **Step 3: Rename plugin identifiers**

Change plugin IDs, module names, binary names, README placeholders, and frontend plugin metadata from template defaults to `rainbond-vm`.

- [ ] **Step 4: Wire frontend build artifact flow**

Ensure the frontend build output can be copied into `backend/cmd/plugin/static/main.js`.

- [ ] **Step 5: Sanity check tree**

Run: inspect the created tree and remove template-only files that are no longer needed.

## Chunk 2: Backend Bootstrap Controller

### Task 2: Add bootstrap tests for CRD-triggered resource creation

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/provisioner/provisioner_test.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/kube/fake_clients.go`

- [ ] **Step 1: Write a failing test for KubeVirt bootstrap**
- [ ] **Step 2: Run the targeted Go test and verify it fails**
- [ ] **Step 3: Write a failing test for CDI bootstrap**
- [ ] **Step 4: Run the targeted Go test and verify it fails**

### Task 3: Implement provisioner and CRD watcher

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/config/config.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/kube/client.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/provisioner/provisioner.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/watcher/crd_watcher.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/cmd/plugin/main.go`

- [ ] **Step 1: Implement minimal provisioner logic**
- [ ] **Step 2: Re-run targeted tests and make them pass**
- [ ] **Step 3: Add informer-driven watcher startup**
- [ ] **Step 4: Run backend tests for bootstrap packages**

## Chunk 3: Controlled KubeVirt Config API

### Task 4: Add failing tests for KubeVirt config read and patch behavior

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/service/kubevirt_config_test.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/model/kubevirt.go`

- [ ] **Step 1: Write failing read-model test**
- [ ] **Step 2: Run targeted test and verify it fails**
- [ ] **Step 3: Write failing patch-behavior test**
- [ ] **Step 4: Run targeted test and verify it fails**

### Task 5: Implement controlled-field service

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/service/kubevirt_config.go`

- [ ] **Step 1: Implement config extraction from unstructured KubeVirt**
- [ ] **Step 2: Implement controlled merge patch generation**
- [ ] **Step 3: Re-run targeted tests and make them pass**

### Task 6: Add and implement HTTP API handlers

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/httpapi/handlers_test.go`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/internal/httpapi/handlers.go`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/pkg/server/server.go`

- [ ] **Step 1: Write failing handler test for install status**
- [ ] **Step 2: Write failing handler test for config read/update**
- [ ] **Step 3: Run targeted tests and verify they fail**
- [ ] **Step 4: Implement JSON handlers and route registration**
- [ ] **Step 5: Re-run handler tests and make them pass**

## Chunk 4: Frontend Platform Page

### Task 7: Reduce the template to one root page

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/moudle.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/pluginData.json`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/page/RootPage/index.js`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/page/RootPage/index.less`
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/moudle/rootPage.js`

- [ ] **Step 1: Remove unused enterprise pages**
- [ ] **Step 2: Register `RainbondRootPagePlugin().setRootPage(...)`**
- [ ] **Step 3: Add the VM configuration page shell**

### Task 8: Add API helper and form behavior

**Files:**
- Create: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/utils/basePath.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/utils/request.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/api/index.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/zh-CN.json`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/ui/src/locales/en-US.json`

- [ ] **Step 1: Implement proxy-aware base path helper**
- [ ] **Step 2: Add backend API wrappers**
- [ ] **Step 3: Bind page state to install status and config payloads**
- [ ] **Step 4: Build the frontend and fix compile issues**

## Chunk 5: Final Integration and Verification

### Task 9: Embed the built UI and verify the end-to-end package

**Files:**
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/backend/cmd/plugin/static/main.js`
- Modify: `/Users/zhangqihang/MyWork/workrc/rainbond-plugins/rainbond-vm/README.md`

- [ ] **Step 1: Copy the built frontend asset into backend static path**
- [ ] **Step 2: Document build and run flow**
- [ ] **Step 3: Run `go test ./...` in backend**
- [ ] **Step 4: Run `go vet ./...` in backend**
- [ ] **Step 5: Run `go build ./...` in backend**
- [ ] **Step 6: Run `yarn build` in ui**
