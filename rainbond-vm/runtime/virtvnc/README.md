# virtvnc runtime

This context retains the VM template's existing noVNC and Kubernetes API proxy
contract while supplying native amd64 and arm64 executables.

- `/static` comes unchanged from the immutable legacy image
  `image.goodrain.com/enterprise/cd5d2be195094591bfc03944b3706bfd:20260423143811@sha256:3371505595cdd93c3ba5aa7451424bae0fbeff51254e3b3a3b5919fe8d070f3d`.
  Its 118 effective assets contain HTML, JavaScript, CSS, fonts and media, with no
  native executable or symlink. They remain owned by root and readable at mode
  `0644`. The legacy stage is only a source for `COPY`; its amd64 programs never run.
- The old executable is byte-identical to the official Linux/amd64 `kubectl`
  **v1.15.3**. Each architecture downloads that exact release from `dl.k8s.io`
  and verifies the SHA-256 recorded in the Dockerfile. Both binaries are static
  ELF files, allowing the pinned official distroless Debian 12 base without a
  shell or legacy OS libraries.
- `USER 1001`, the executable's original PATH location and proxy arguments are
  retained without forcing a primary group: neither the old image nor the
  pinned runtime has a passwd entry for UID `1001`. Both image configurations
  leave `HOME` and `KUBECONFIG` unset;
  `WORKDIR /` preserves the original `/.kube/config` lookup location instead of
  inheriting the distroless `/home/nonroot` working directory. No kubeconfig,
  ServiceAccount token or other credential is copied into the image; existing
  component environment variables and mounts continue to supply access.
- The proxy still listens on its default port **8001**. No `EXPOSE` metadata is
  added, matching the original image; retain the existing Rainbond component's
  port and mount configuration.

The version check must invoke the executable directly because the runtime has
no shell: `kubectl version --client=true --short=true`. It prints the client
version without starting the proxy or contacting Kubernetes.

This is an architecture adaptation of the existing helper. It does not replace
the VM management pages, modify VNC assets or remove the external proxy needed
by the current Console VNC routes.
