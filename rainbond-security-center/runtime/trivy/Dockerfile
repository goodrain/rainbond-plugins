# Keep the existing K3s scanner configuration on the verified multi-arch image.
FROM docker.m.daocloud.io/aquasec/trivy:0.71.1@sha256:53570e6911c2361ebe7995228088cf83a6b9b73e7f3cdca44bd8f8f425e80fa7

ENV CONTAINERD_ADDRESS=/run/containerd/containerd.sock \
    CONTAINERD_NAMESPACE=k8s.io
