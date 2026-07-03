FROM docker.m.daocloud.io/aquasec/trivy:0.71.1

ENV CONTAINERD_ADDRESS=/run/containerd/containerd.sock
ENV CONTAINERD_NAMESPACE=k8s.io
