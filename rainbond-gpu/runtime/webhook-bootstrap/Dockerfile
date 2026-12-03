# Copy only the official native certgen binary; never generate keys at build time.
FROM registry.k8s.io/ingress-nginx/kube-webhook-certgen:v1.6.9@sha256:01038e7de14b78d702d2849c3aad72fd25903c4765af63cf16aa3398f5d5f2dd AS certgen

FROM --platform=$BUILDPLATFORM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS tools

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=certgen /kube-webhook-certgen /out/kube-webhook-certgen
ARG TARGETARCH

# kubectl checksums are from dl.k8s.io; certgen checksums were verified against
# the official pinned image's binary layers, including each ELF architecture.
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) kubectl_sha=2ffd023712bbc1a9390dbd8c0c15201c165a69d394787ef03eda3eccb4b9ac06; \
             certgen_sha=fa7293d969b62bd9a1c4aecaef1d676d64d773b9a69dc2f277f91b59074dca08 ;; \
      arm64) kubectl_sha=1d8b4e6443c7df8e92a065d88d146142a202fea5ec694135b83d9668529ea3b1; \
             certgen_sha=1733fb53b12f11b5727cb9ffaaf6b08ae20829a4c6f1f90855fbf230ab83ae4c ;; \
      *) echo "Unsupported bootstrap architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl --fail --location --retry 3 \
      "https://dl.k8s.io/release/v1.30.4/bin/linux/${TARGETARCH}/kubectl" \
      --output /out/kubectl; \
    printf '%s  %s\n' "${kubectl_sha}" /out/kubectl | sha256sum --check -; \
    printf '%s  %s\n' "${certgen_sha}" /out/kube-webhook-certgen | sha256sum --check -; \
    chmod 0755 /out/kubectl /out/kube-webhook-certgen

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

COPY --from=tools --chmod=0755 /out/kubectl /out/kube-webhook-certgen /usr/local/bin/
COPY --chmod=0755 bootstrap /usr/local/bin/bootstrap

USER 65532:65532
WORKDIR /tmp
ENTRYPOINT ["/usr/local/bin/bootstrap"]
CMD []
