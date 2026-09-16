# Rainbond API 配置指南

## 概述

rbd-pipeline-operator 需要 Rainbond API 的访问配置，以便在创建 Executor Job 时将这些配置传递给执行器。这样可以避免在 Workflow CR 中明文存储敏感信息。

## 配置方式

### 方式一：直接修改 Deployment（仅用于测试）

编辑 `config/manager/deployment.yaml`，修改环境变量：

```yaml
env:
- name: RAINBOND_API_URL
  value: "http://your-rainbond-api-url"  # 修改为实际的 API 地址
- name: RAINBOND_API_TOKEN
  value: "your-token-here"  # 不推荐：明文存储
```

**注意**：不推荐在生产环境使用明文存储 Token。

### 方式二：使用 Secret（推荐）

1. 创建 Secret 存储 Rainbond API Token：

```bash
kubectl create secret generic rainbond-api-secret \
  -n rbd-pipeline \
  --from-literal=url='http://your-rainbond-api-url' \
  --from-literal=token='your-openapi-token'
```

2. 修改 `config/manager/deployment.yaml`，使用 Secret：

```yaml
env:
- name: RAINBOND_API_URL
  valueFrom:
    secretKeyRef:
      name: rainbond-api-secret
      key: url
- name: RAINBOND_API_TOKEN
  valueFrom:
    secretKeyRef:
      name: rainbond-api-secret
      key: token
```

3. 重新部署 Operator：

```bash
kubectl apply -f config/manager/deployment.yaml
```

### 方式三：使用环境变量（开发环境）

如果直接运行 Operator（非 Kubernetes 部署），可以设置环境变量：

```bash
export RAINBOND_API_URL="http://your-rainbond-api-url"
export RAINBOND_API_TOKEN="your-openapi-token"
./bin/manager
```

## 如何获取 Rainbond API Token

1. 登录 Rainbond 控制台
2. 进入 **企业管理** → **OpenAPI 管理**
3. 创建或查看 OpenAPI Token
4. 复制 Token 值用于配置

## 验证配置

### 1. 检查 Operator 日志

```bash
kubectl logs -n rbd-pipeline -l app=rbd-pipeline-operator
```

查看启动日志中是否包含 Rainbond API 配置：

```
Operator configuration  executor-image=... rainbond-api-url=http://...
```

### 2. 检查 Executor Job 环境变量

创建一个测试 Workflow 后，检查创建的 Job：

```bash
kubectl get job -n rbd-pipeline
kubectl get job -n rbd-pipeline <job-name> -o yaml
```

查看 Pod 模板的环境变量部分，确认包含：

```yaml
env:
- name: RAINBOND_API_URL
  value: http://...
- name: RAINBOND_API_TOKEN
  value: ...
```

### 3. 测试部署任务

创建包含 deploy 任务的流水线模板并执行，检查是否能成功调用 Rainbond API。

## 安全建议

1. **使用 Secret**：生产环境必须使用 Kubernetes Secret 存储 API Token
2. **RBAC 控制**：限制对 Secret 的访问权限
3. **定期轮换**：定期更新 API Token
4. **加密传输**：使用 HTTPS 访问 Rainbond API
5. **审计日志**：启用 API 访问审计日志

## 故障排查

### Executor Job 无法访问 Rainbond API

**症状**：
```
RAINBOND_API_URL environment variable is required
```

**解决**：
1. 检查 Operator Deployment 是否包含环境变量配置
2. 检查 Secret 是否正确创建
3. 重启 Operator Pod 使配置生效

### API 调用失败

**症状**：
```
Failed to deploy: unauthorized
```

**解决**：
1. 验证 API Token 是否有效
2. 检查 Token 是否具有足够权限（需要企业管理员权限）
3. 检查 API URL 是否正确（包括协议和端口）

### 网络连接问题

**症状**：
```
Failed to deploy: dial tcp: no such host
```

**解决**：
1. 检查 Executor Job 是否能访问 Rainbond API（网络策略）
2. 验证 API URL 格式是否正确
3. 检查 DNS 解析是否正常

## 相关文档

- [Deploy 任务使用指南](../rbd-pipeline-executor/DEPLOY_TASK_USAGE.md)
- [任务类型实现状态](../rbd-pipeline-api/TASK_TYPES_STATUS.md)
- [Rainbond OpenAPI 文档](https://www.rainbond.com/docs/)
