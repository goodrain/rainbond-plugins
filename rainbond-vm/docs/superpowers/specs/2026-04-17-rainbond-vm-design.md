# Rainbond VM Plugin Design

## 1. Background

`rainbond-vm` is a Rainbond plugin backend service plus a platform-level plugin page used to bootstrap and manage KubeVirt-related cluster resources.

The current failure mode is installation ordering:

1. KubeVirt/CDI operators are installed from the app market.
2. Their `CustomResourceDefinition` objects are not ready yet.
3. The platform or operator attempts to create `KubeVirt` / `CDI` custom resources too early.
4. Installation becomes broken and requires manual intervention.

This plugin closes that gap by waiting for target CRDs, creating the base CRs when they become available, and exposing HTTP APIs plus a platform page for later KubeVirt configuration.

## 2. Goals

- Watch `kubevirts.kubevirt.io` CRD creation and create `KubeVirt` `rbd-plugins/kubevirt` once it is possible.
- Watch `cdis.cdi.kubevirt.io` CRD creation and create `CDI` `cdi` once it is possible.
- Keep creation logic idempotent.
- Provide HTTP APIs to read and update controlled KubeVirt configuration.
- Provide a platform-level frontend page that uses the Rainbond proxy path.

## 3. Non-Goals

- No automatic overwrite of unrelated manual edits in existing `KubeVirt` objects.
- No CDI editing API in v1.
- No VM lifecycle management, VM templates, or disk passthrough workflow in v1.
- No complex frontend routing tree; one focused platform page only.

## 4. User Journey

### 4.1 Install path

1. User installs the VM plugin/operator bundle from the app market.
2. Plugin backend starts.
3. Backend watches CRD readiness.
4. When `kubevirts.kubevirt.io` exists, backend creates `rbd-plugins/kubevirt` if missing.
5. When `cdis.cdi.kubevirt.io` exists, backend creates `cdi` if missing.
6. User opens the platform plugin page to confirm install status and configure KubeVirt features.

### 4.2 Platform page

The page is platform-level, not app-level.

It shows:

- CRD and CR readiness for KubeVirt and CDI
- Current controlled KubeVirt configuration
- Editable `featureGates`
- Editable `pciHostDevices`
- Editable `usb` selectors

## 5. Architecture

The project lives under `rainbond-plugins/rainbond-vm` and contains:

- `backend/`: Go plugin backend service
- `ui/`: frontend plugin page copied and adapted from `rainbond-enterprise-base`
- `docs/`: design, implementation, and usage docs

### 5.1 Backend runtime

The backend is a single binary with these responsibilities:

- serve `/static/main.js`
- serve `/healthz`
- serve `/api/v1/...`
- watch target CRDs
- create base KubeVirt/CDI CRs when possible

### 5.2 Frontend runtime

Frontend requests go through the Rainbond proxy prefix:

`/console/regions/{regionName}/backend/plugins/rainbond-vm`

The plugin backend itself only registers:

- `/static/main.js`
- `/healthz`
- `/api/v1/install/status`
- `/api/v1/kubevirt/config`

## 6. Resource Management Strategy

### 6.1 KubeVirt

When `kubevirts.kubevirt.io` exists and `rbd-plugins/kubevirt` does not exist, create the minimal base object:

- `apiVersion: kubevirt.io/v1`
- `kind: KubeVirt`
- `metadata.name: kubevirt`
- `metadata.namespace: rbd-plugins`
- `spec.configuration.imagePullPolicy: IfNotPresent`
- `spec.imagePullPolicy: IfNotPresent`

No default `featureGates`, `pciHostDevices`, or `usb` entries are written during bootstrap.

### 6.2 CDI

When `cdis.cdi.kubevirt.io` exists and `cdi` does not exist, create:

- `apiVersion: cdi.kubevirt.io/v1beta1`
- `kind: CDI`
- `metadata.name: cdi`
- provided base `spec.config.featureGates`
- `imagePullPolicy: IfNotPresent`
- linux-only infra/workload node selectors

### 6.3 Controlled fields

Only these KubeVirt fields are managed by the config API:

- `spec.configuration.developerConfiguration.featureGates`
- `spec.configuration.permittedHostDevices.pciHostDevices`
- `spec.configuration.permittedHostDevices.usb`

Updates are applied as targeted merge patches so unrelated object fields remain untouched.

## 7. API Design

### 7.1 `GET /api/v1/install/status`

Returns:

- `kubevirtCRDReady`
- `kubevirtCRExists`
- `cdiCRDReady`
- `cdiCRExists`

### 7.2 `GET /api/v1/kubevirt/config`

Returns:

- `featureGates`
- `pciHostDevices`
- `usb`
- `kubevirtExists`
- `phase`
- `conditions`

### 7.3 `PUT /api/v1/kubevirt/config`

Request body contains only controlled fields:

- `featureGates`
- `pciHostDevices`
- `usb`

Server behavior:

- validate required child fields
- normalize empties to empty arrays
- deduplicate repeated values where possible
- patch only controlled KubeVirt fields

## 8. Frontend Design

The frontend uses `RainbondRootPagePlugin` and exposes one root page.

The page contains:

- install status cards
- feature gates editor
- PCI host device editable table
- USB host device editable table with nested selectors
- save action

The request helper computes the proxy base path using:

- `baseInfo.region_name`
- fallback `baseInfo.globalUtile.getCurrRegionName()`

## 9. Testing Strategy

Backend:

- unit test CR bootstrap logic
- unit test KubeVirt config patch generation
- unit test HTTP handlers and payload validation

Frontend:

- build verification
- page render sanity
- request path generation sanity

## 10. Risks and Mitigations

- CRD exists but CRD-serving API is not fully ready:
  - use retryable ensure logic and informer resync
- Existing KubeVirt object has partial configuration:
  - patch only controlled fields
- Frontend path drift with proxy format:
  - centralize proxy base-path helper
