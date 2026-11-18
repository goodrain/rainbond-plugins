apiVersion: admissionregistration.k8s.io/v1
kind: MutatingWebhookConfiguration
metadata:
  name: rainbond-gpu
webhooks:
  - name: gpu-workloads.rainbond.io
    admissionReviewVersions:
      - v1
    clientConfig:
      caBundle: ${CA_BUNDLE}
      service:
        namespace: rbd-plugins
        name: rainbond-gpu
        port: 443
        path: /admission/v1/mutate-workloads
    rules:
      - apiGroups:
          - apps
        apiVersions:
          - v1
        operations:
          - CREATE
          - UPDATE
        resources:
          - deployments
          - statefulsets
        scope: Namespaced
    objectSelector:
      matchExpressions:
        - key: service_alias
          operator: Exists
    sideEffects: None
    failurePolicy: Ignore
    matchPolicy: Equivalent
    reinvocationPolicy: Never
    timeoutSeconds: 2