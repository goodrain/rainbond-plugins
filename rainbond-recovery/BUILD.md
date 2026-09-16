# 编译说明

## 依赖要求

- Go 1.24.0+
- K8s client-go v0.29.11

## 编译

```bash
# 编译主程序
go build -o disaster-backup-plugin ./cmd

# 或者使用 make
make build
```

## K8s 依赖说明

本项目使用 K8s client-go 来备份和恢复 PV/PVC 资源。依赖冲突已经解决，详见 [K8S_DEPENDENCY_FIX.md](K8S_DEPENDENCY_FIX.md)。

不需要任何特殊的编译标志，K8s 功能是内置的。

## Docker 构建

```bash
docker build -t rainbond/disaster-backup:latest .
```

## 运行

```bash
# 在 K8s 集群外运行（需要 kubeconfig）
export KUBECONFIG=/path/to/kubeconfig
./disaster-backup-plugin --port 8080

# 在 K8s 集群内运行（自动使用 InClusterConfig）
kubectl apply -f deploy/deployment.yaml
```
