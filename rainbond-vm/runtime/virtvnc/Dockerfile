# This amd64-only stage supplies inert, unchanged noVNC assets. Never run it.
FROM --platform=linux/amd64 image.goodrain.com/enterprise/cd5d2be195094591bfc03944b3706bfd:20260423143811@sha256:3371505595cdd93c3ba5aa7451424bae0fbeff51254e3b3a3b5919fe8d070f3d AS legacy_static

FROM --platform=$BUILDPLATFORM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS native_kubectl

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

ARG TARGETARCH

# The legacy amd64 kubectl matches this official v1.15.3 binary byte for byte.
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) virtvnc_kubectl_sha=6e805054a1fb2280abb53f75b57a1b92bf9c66ffe0d2cdcd46e81b079d93c322 ;; \
      arm64) virtvnc_kubectl_sha=a7a4a2c1c56d86c89a5edf3d8d78747a29cf3702d0d2df326ff940ef70048aa2 ;; \
      *) echo "Unsupported virtvnc architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    mkdir -p /out; \
    curl --fail --location --retry 3 \
      "https://dl.k8s.io/release/v1.15.3/bin/linux/${TARGETARCH}/kubectl" \
      --output /out/kubectl; \
    printf '%s  %s\n' "${virtvnc_kubectl_sha}" /out/kubectl | sha256sum --check -; \
    chmod 0755 /out/kubectl

# Both verified official kubectl binaries are static ELF files (no PT_INTERP).
FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab

# Restore the legacy working directory instead of /home/nonroot. Both source
# images leave HOME/KUBECONFIG unset; keep credential/config mounts external.
ENV PATH=/opt/bitnami/kubectl/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

WORKDIR /

COPY --from=native_kubectl --chown=1001:1001 --chmod=0755 /out/kubectl /opt/bitnami/kubectl/bin/kubectl
COPY --from=legacy_static /static /static

USER 1001

# Retain the original proxy flags and its default port 8001. The legacy image
# declared no EXPOSE metadata; Rainbond's existing port/mount settings stay put.
ENTRYPOINT ["kubectl"]
CMD ["proxy", "--www=/static", "--accept-hosts=^.*$", "--address=[::]", "--api-prefix=/k8s/", "--www-prefix="]
