# Environment Configuration

## Required Environment Variables

### Executor Service

```bash
# Lark (Feishu) App Credentials
LARK_APP_ID=cli_xxxxxxxxxxxxx
LARK_APP_SECRET=xxxxxxxxxxxxxxxxxxxxxxxx

# Kubernetes Configuration
KUBECONFIG=/path/to/kubeconfig  # Optional if running in-cluster
KUBERNETES_NAMESPACE=default
```

### API Service

```bash
# Lark (Feishu) App Credentials
LARK_APP_ID=cli_xxxxxxxxxxxxx
LARK_APP_SECRET=xxxxxxxxxxxxxxxxxxxxxxxx

# Kubernetes Configuration
KUBECONFIG=/path/to/kubeconfig  # Optional if running in-cluster
KUBERNETES_NAMESPACE=default

# API Service Configuration
API_PORT=8080
```

## Kubernetes Deployment

### Executor Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: rbd-pipeline-executor
spec:
  template:
    spec:
      containers:
      - name: executor
        image: rbd-pipeline-executor:latest
        env:
        - name: LARK_APP_ID
          valueFrom:
            secretKeyRef:
              name: lark-credentials
              key: app-id
        - name: LARK_APP_SECRET
          valueFrom:
            secretKeyRef:
              name: lark-credentials
              key: app-secret
```

### API Service Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: rbd-pipeline-api
spec:
  template:
    spec:
      containers:
      - name: api
        image: rbd-pipeline-api:latest
        env:
        - name: LARK_APP_ID
          valueFrom:
            secretKeyRef:
              name: lark-credentials
              key: app-id
        - name: LARK_APP_SECRET
          valueFrom:
            secretKeyRef:
              name: lark-credentials
              key: app-secret
        - name: API_PORT
          value: "8080"
```

### Secret Configuration

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: lark-credentials
type: Opaque
stringData:
  app-id: cli_xxxxxxxxxxxxx
  app-secret: xxxxxxxxxxxxxxxxxxxxxxxx
```

## Getting Lark Credentials

1. Visit [Feishu Open Platform](https://open.feishu.cn/)
2. Create a new app or use existing app
3. Get App ID and App Secret from app settings
4. Configure webhook URL: `https://your-domain/api/v1/approval/callback`
5. Grant required permissions:
   - Send messages to users
   - Receive interactive card events
