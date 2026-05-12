# Rainbond Hub Plugin Design

## 1. Background

Rainbond clusters already expose the built-in image registry configuration through `RainbondCluster.spec.imageHub`.

Today administrators have no dedicated platform page to inspect repositories, review tags, retag images, delete obsolete images, or import and export image archives directly from the browser.

This plugin adds a focused management plane for that cluster-level registry without asking users to re-enter registry credentials.

## 2. Goals

- Read the active image registry configuration from `rbd-system/rainbondcluster`.
- Show registry connectivity and configuration status on a standalone plugin page.
- List repositories and tags from the configured registry.
- Support delete and retag actions through registry HTTP APIs.
- Reserve browser-driven tar import and export workflows behind stable plugin APIs.

## 3. Non-Goals

- No multi-registry switching in v1.
- No background task center or async job system in v1.
- No vulnerability scanning, storage quota analytics, or permission delegation in v1.
- No local persistence database in v1.

## 4. User Journey

### 4.1 Entry

1. User opens the standalone `rainbond-hub` plugin page.
2. Frontend requests `/api/v1/imagehub/status`.
3. Backend reads `RainbondCluster.spec.imageHub` and probes the target registry.
4. The page shows whether the registry is configured and reachable.

### 4.2 Daily operations

1. User refreshes or searches the image list.
2. Frontend calls `/api/v1/images` with repository and tag filters.
3. Backend queries the configured registry and returns normalized image rows.
4. User can delete a tag, create a new tag from an existing tag, or prepare import/export operations.

### 4.3 Failure path

If the registry configuration is missing, malformed, or unreachable, the page keeps the operator on a single screen and shows the exact connectivity state instead of asking for extra credentials.

## 5. Architecture

The project lives under `rainbond-plugins/rainbond-hub` and contains:

- `backend/`: Go plugin backend service
- `ui/`: frontend plugin page
- `docs/`: design and implementation notes

### 5.1 Backend runtime

The backend is a single binary with these responsibilities:

- serve `/healthz`
- serve `/api/v1/...`
- read the Rainbond cluster resource through the Kubernetes API
- proxy registry operations through authenticated HTTP requests

### 5.2 Frontend runtime

Frontend requests go through the Rainbond proxy prefix:

`/console/regions/rainbond/backend/plugins/rainbond-hub`

The page is a platform-level plugin and does not depend on an app-level route.

## 6. Data Model

No business database is introduced.

The backend reads:

- `RainbondCluster.spec.imageHub.domain`
- `RainbondCluster.spec.imageHub.username`
- `RainbondCluster.spec.imageHub.password`

The plugin returns normalized runtime models:

- imageHub status
- image list rows
- image manifest metadata

## 7. API Design

### 7.1 `GET /api/v1/imagehub/status`

Returns:

- `enabled`
- `domain`
- `username`
- `reachable`
- `error`

### 7.2 `GET /api/v1/images`

Query params:

- `repository`
- `tag`
- `page`
- `page_size`

Returns paginated image rows with:

- `repository`
- `tag`
- `digest`
- `mediaType`

### 7.3 `GET /api/v1/images/{repository}/tags/{tag}`

Returns manifest metadata for a specific image tag.

### 7.4 `POST /api/v1/images/{repository}/retag`

Request body:

- `sourceTag`
- `targetTag`
- `deleteSource`

### 7.5 `DELETE /api/v1/images/{repository}/tags/{tag}`

Deletes the registry manifest behind the target tag.

### 7.6 `POST /api/v1/images/import`

Multipart upload endpoint used by the browser import dialog.

### 7.7 `POST /api/v1/images/{repository}/tags/{tag}/export`

Browser export endpoint used to download image archives.

## 8. Testing Strategy

Backend:

- HTTP handler tests for route parsing, request validation, and error mapping
- service tests for status, list, retag, and delete flows

Frontend:

- `yarn build` verification
- plugin rendering sanity for status card, image table, and action dialogs

## 9. Risks and Mitigations

- Some registries disable `_catalog`:
  - keep the registry client isolated so the listing strategy can be replaced later
- Import/export archive handling is larger than the v1 skeleton:
  - keep API contracts stable now and iterate the archive engine separately
- Registry domain may omit scheme:
  - normalize the base URL in one backend helper
