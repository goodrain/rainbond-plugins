# Database plugin release assets

These are the sources used by the published `rainbond-kb/v1.1.0` delivery bundle.
They accompany the backend source under `rainbond-kb/`. Both amd64 and arm64
marketplace templates use these assets.

## Installation key

`bootstrap/initialize-data-protection-key.py` runs in the installation Job in
`bootstrap/job.json`. The Job uses the existing platform-plugin service account
in `rbd-plugins`; it does not grant RBAC permissions. It preserves an existing
data protection encryption key, or generates one inside the target installation
when the Secret is absent. It never logs key values or service-account tokens.
The Job contains the exact Python source, so the installation does not need a
separate source download. Do not apply it outside the normal plugin installation
flow without reviewing the target environment and its existing permissions.

## Engine charts

`packaging/arm-charts/upstream/` contains the original public KubeBlocks 1.0.1
chart archives. The directory name reflects the release in which the helper
image was introduced; the resulting image supports both architectures.
`provenance.json` records upstream URLs, upstream and patched SHA256 checksums,
and each transformation. Reproduce the patched archives offline:

```sh
python3 rainbond-kb/deploy/release/packaging/patch_arm_charts.py
```

The patches select the ApeCloud domestic image registry, remove the unsupported
Elasticsearch 6 template that duplicates the Elasticsearch 8 definition, disable
Elasticsearch backup credential tracing, and remove trailing YAML tabs in MinIO.

Build the helper image with both architectures:

```sh
docker buildx build --platform linux/amd64,linux/arm64 \
  -t "$CHART_IMAGE" \
  rainbond-kb/deploy/release/packaging/arm-charts
```

The published helper image is
`registry.cn-hangzhou.aliyuncs.com/rbd-plugins/rainbond-kb-charts:1.0.1-extra-20261202-r3@sha256:7be24db5b0cca414f7746a7f52beb56a742888264210646645deae0346cd5f56`.
The final per-architecture marketplace templates are delivery artifacts in the
[1.1.0 release](https://github.com/goodrain/rainbond-plugins/releases/tag/rainbond-kb/v1.1.0).
They contain no environment Secret values, registry credentials, or minimum
Rainbond platform version restriction.

Validate asset reproducibility, Job/source consistency, key reuse, creation races,
TLS verification, and namespace guards from the repository root:

```sh
python3 -m unittest discover -s tests/plugin-ci -p test_database_release_assets.py
```
