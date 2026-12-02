# Preserve the scanner, Java and Node versions used by the existing x86 image.
# The pinned index contains native linux/amd64 and linux/arm64 bases.
FROM amazoncorretto:21.0.9-al2023@sha256:6a02eb75a4d7e293f30f2199834ec828023cc48056b89a1ffd977dfd3a2657e1

ARG TARGETARCH

ENV HOME=/tmp \
    XDG_CONFIG_HOME=/tmp \
    SONAR_SCANNER_HOME=/opt/sonar-scanner \
    SONAR_USER_HOME=/opt/sonar-scanner/.sonar \
    SRC_PATH=/usr/src \
    SCANNER_WORKDIR_PATH=/tmp/.scannerwork \
    PATH=/opt/sonar-scanner/bin:${PATH} \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8

RUN set -eux; \
    dnf install -y --setopt=install_weak_deps=False git tar xz unzip shadow-utils ca-certificates; \
    if ! command -v curl >/dev/null; then dnf install -y curl-minimal; fi; \
    dnf clean all; \
    grep -F 'IMPLEMENTOR_VERSION="Corretto-21.0.9.11.1"' "${JAVA_HOME}/release"; \
    grep -F 'JAVA_VERSION="21.0.9"' "${JAVA_HOME}/release"

# The generic distribution has no bundled x86 JRE. It uses the native Java above.
RUN set -eux; \
    curl --fail --location --retry 3 \
      https://binaries.sonarsource.com/Distribution/sonar-scanner-cli/sonar-scanner-cli-8.0.1.6346.zip \
      --output /tmp/sonar-scanner.zip; \
    printf '%s  %s\n' '8fbfb1eb546b734a60fc3e537108f06e389a8ca124fbab3a16236a8a51edcc15' /tmp/sonar-scanner.zip | sha256sum --check -; \
    unzip -q /tmp/sonar-scanner.zip -d /opt; \
    mv /opt/sonar-scanner-8.0.1.6346 "${SONAR_SCANNER_HOME}"; \
    rm /tmp/sonar-scanner.zip

# Pin each native Node archive instead of accepting the current DNF patch level.
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) scanner_node_arch=x64; scanner_node_sha=c0649af18e6a24f6fe5535a3e86b341dd49a8e71117c8b68bde973ef834f16f2 ;; \
      arm64) scanner_node_arch=arm64; scanner_node_sha=0b2d9f564b6594222a62c82e1df2efe119dd4a4aff29644f4dd325bf360b6bcc ;; \
      *) echo "Unsupported scanner architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    curl --fail --location --retry 3 \
      "https://nodejs.org/dist/v22.19.0/node-v22.19.0-linux-${scanner_node_arch}.tar.xz" \
      --output /tmp/scanner-node.tar.xz; \
    printf '%s  %s\n' "${scanner_node_sha}" /tmp/scanner-node.tar.xz | sha256sum --check -; \
    tar -xJf /tmp/scanner-node.tar.xz -C /usr/local --strip-components=1; \
    ln -s /usr/local/bin/node /usr/bin/node-22; \
    ln -s /usr/bin/node-22 /usr/bin/node; \
    rm /tmp/scanner-node.tar.xz

RUN set -eux; \
    groupadd --system --gid 1000 scanner-cli; \
    useradd --system --uid 1000 --gid scanner-cli --home-dir /tmp --no-create-home scanner-cli; \
    mkdir -p "${SRC_PATH}" "${SONAR_USER_HOME}" "${SCANNER_WORKDIR_PATH}"; \
    chown -R scanner-cli:scanner-cli "${SONAR_SCANNER_HOME}" "${SRC_PATH}" "${SCANNER_WORKDIR_PATH}"

USER scanner-cli
WORKDIR /usr/src

RUN set -eux; \
    test "$(node --version)" = v22.19.0; \
    git --version; \
    test -w "${SONAR_USER_HOME}"; \
    sonar-scanner --version

# The existing scan Job overrides this with /bin/sh -c and supplies its own args.
CMD ["sonar-scanner"]
