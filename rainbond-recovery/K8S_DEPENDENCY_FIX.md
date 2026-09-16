# K8s 依赖冲突解决方案

## 问题描述

在使用 K8s client-go 时遇到依赖冲突：

```
sigs.k8s.io/structured-merge-diff/v4 vs v6 版本冲突
go.yaml.in/yaml/v3 vs gopkg.in/yaml/v3 路径冲突
```

## 根本原因

1. **structured-merge-diff 冲突**
   - k8s.io/apimachinery 使用 v4
   - 新版本的 k8s.io/kube-openapi 引入了 v6
   - 两个版本的类型定义不兼容

2. **yaml 路径冲突**
   - github.com/google/gnostic-models v0.7.0 使用 `go.yaml.in/yaml/v3`
   - 其他包使用 `gopkg.in/yaml.v3`
   - Go 将它们视为不同的模块

## 最终解决方案

### 步骤 1：使用稳定的 K8s 版本

```bash
# 使用 K8s v0.29.11（经过验证的稳定版本）
go get k8s.io/api@v0.29.11
go get k8s.io/apimachinery@v0.29.11
go get k8s.io/client-go@v0.29.11
```

**为什么选择 v0.29**：
- ✅ 使用 structured-merge-diff v4（稳定）
- ✅ 与 Go 1.24 兼容
- ✅ 功能完整，API 稳定
- ❌ v0.31+ 需要 Go 1.25+
- ❌ v0.28 有 kube-openapi 兼容性问题

### 步骤 2：降级 gnostic-models

```bash
# 使用不引入 go.yaml.in 的旧版本
go get github.com/google/gnostic-models@v0.6.9-0.20230804172637-c7be7c783f49
```

### 步骤 3：清理依赖

```bash
go mod tidy
```

### 步骤 4：验证

```bash
# 检查不应该有 v6 或 go.yaml.in
grep "structured-merge-diff" go.mod
grep "yaml" go.mod

# 正常编译
go build ./cmd
```

## 最终的 go.mod 关键依赖

```go
require (
    k8s.io/api v0.29.11
    k8s.io/apimachinery v0.29.11
    k8s.io/client-go v0.29.11
    sigs.k8s.io/yaml v1.4.0
)

require (
    github.com/google/gnostic-models v0.6.9-0.20230804172637-c7be7c783f49 // indirect
    sigs.k8s.io/structured-merge-diff/v4 v4.4.1 // indirect
    // 注意：没有 v6，没有 go.yaml.in
)
```

## 移除 Build Tags

由于依赖冲突已解决，不再需要 build tags：

```bash
# 删除 stub 文件
rm pkg/service/k8s_client_stub.go
rm pkg/service/k8s_exporter_stub.go

# 从 K8s 文件中移除 build tags
sed -i '' '1,3d' pkg/service/k8s_exporter.go
sed -i '' '1,3d' pkg/service/k8s_restorer.go

# 重命名文件
mv pkg/service/k8s_restorer_real.go pkg/service/k8s_restorer.go
```

## 使用方式

现在可以直接编译，不需要任何特殊标志：

```bash
# 正常编译
go build ./cmd

# Docker 构建
docker build -t rainbond/disaster-backup:latest .

# 在 K8s 中部署
kubectl apply -f deploy/deployment.yaml
```

## 依赖版本兼容性矩阵

| Go 版本 | K8s 版本 | structured-merge-diff | 状态 |
|---------|----------|----------------------|------|
| 1.24    | 0.29.x   | v4.4.1              | ✅ 推荐 |
| 1.24    | 0.28.x   | v4.2.3              | ⚠️ kube-openapi 问题 |
| 1.25+   | 0.31.x   | v4/v6 混合          | ⚠️ 需要 Go 1.25+ |
| 1.23    | 0.29.x   | v4.4.1              | ⚠️ 部分功能受限 |

## 故障排除

### 如果再次出现 v6 冲突

```bash
# 检查哪个包引入了 v6
go mod why sigs.k8s.io/structured-merge-diff/v6

# 降级对应的包
go get <package>@<older-version>
```

### 如果出现 yaml 路径冲突

```bash
# 检查谁引入了 go.yaml.in
go mod why go.yaml.in/yaml/v3

# 通常是 gnostic-models，降级它
go get github.com/google/gnostic-models@v0.6.9-0.20230804172637-c7be7c783f49
```

### 如果需要更新 K8s 版本

```bash
# 始终保持三个包版本一致
go get k8s.io/api@v0.X.Y \
       k8s.io/apimachinery@v0.X.Y \
       k8s.io/client-go@v0.X.Y

# 然后检查依赖
go mod tidy
go mod graph | grep structured-merge-diff
```

## 参考链接

- [K8s client-go 兼容性](https://github.com/kubernetes/client-go#compatibility-matrix)
- [structured-merge-diff v4 vs v6](https://github.com/kubernetes-sigs/structured-merge-diff/issues/299)
- [Go Modules 版本管理](https://go.dev/ref/mod)

## 总结

通过使用 K8s v0.29.11 和降级 gnostic-models，成功解决了依赖冲突。现在可以：

- ✅ 正常使用 `go build` 编译
- ✅ 不需要 `-tags=k8s` 标志
- ✅ K8s PV/PVC 备份恢复功能完整可用
- ✅ 依赖版本清晰稳定
