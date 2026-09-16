# K8s 备份恢复 V2 设计文档

## 概述

K8s 备份恢复 V2 版本重新设计了备份和恢复逻辑，支持：

1. **按命名空间组织备份**：将每个团队（租户）的命名空间单独备份
2. **多种资源类型**：支持 Deployment、StatefulSet、DaemonSet、Job、CronJob、Service、ConfigMap、Secret、PVC、PV 等
3. **排除命名空间**：通过环境变量配置需要排除的命名空间（如备份插件所在的命名空间）
4. **全量覆盖恢复**：删除命名空间下所有资源后重新创建，实现完整的灾难恢复

## 配置

### 环境变量

```bash
# 设置排除的命名空间列表（逗号分隔）
export EXCLUDE_NAMESPACES="rbd-system,backup-system,monitoring"
```

如果不设置 `EXCLUDE_NAMESPACES`，将使用默认排除列表：
- `kube-system`
- `kube-public`
- `kube-node-lease`
- `default`

### 使用建议

建议将备份恢复插件部署在一个独立的命名空间中（如 `backup-system`），然后将该命名空间添加到排除列表中：

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: backup-system
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: rainbond-recovery
  namespace: backup-system
spec:
  # ...
  template:
    spec:
      containers:
      - name: rainbond-recovery
        image: rainbond-recovery:latest
        env:
        - name: EXCLUDE_NAMESPACES
          value: "backup-system,kube-system,kube-public,kube-node-lease"
```

## 备份流程

### 1. 查询租户命名空间

从 Region 数据库的 `tenants` 表查询所有租户的命名空间：

```sql
SELECT namespace FROM tenants WHERE namespace IS NOT NULL AND namespace != '';
```

### 2. 过滤排除的命名空间

根据 `EXCLUDE_NAMESPACES` 环境变量过滤掉不需要备份的命名空间。

### 3. 导出每个命名空间的资源

对每个命名空间，导出以下资源：

**配置资源**：
- ConfigMaps
- Secrets

**存储资源**：
- PersistentVolumeClaims (PVCs)

**网络资源**：
- Services

**工作负载资源**：
- Deployments
- StatefulSets
- DaemonSets
- Jobs
- CronJobs

### 4. 导出全局 PVs

导出与已备份 PVCs 相关的 PersistentVolumes (PVs)。

### 5. 组织备份文件

备份文件按命名空间组织：

```
backup.tar.gz
├── manifest.json                    # 备份清单
├── metadata.json                    # 数据库元数据
├── k8s/
│   ├── namespace-1.yaml            # 命名空间1的所有资源
│   ├── namespace-2.yaml            # 命名空间2的所有资源
│   ├── namespace-3.yaml            # 命名空间3的所有资源
│   └── _global.yaml                # 全局资源（PVs）
```

每个命名空间的 YAML 文件包含该命名空间下的所有资源，用 `---` 分隔。

## 恢复流程

### 1. 检查命名空间排除

恢复时同样会检查 `EXCLUDE_NAMESPACES`，跳过排除列表中的命名空间。

### 2. 全量覆盖恢复

对于每个需要恢复的命名空间：

#### 2.1 删除现有资源

按以下顺序删除资源（逆序删除，避免依赖问题）：

1. CronJobs
2. Jobs
3. DaemonSets
4. StatefulSets
5. Deployments
6. Services
7. PVCs（会触发 PV 的删除或释放）
8. ConfigMaps
9. Secrets

等待所有 Pods 被删除完成（最长等待 5 分钟）。

#### 2.2 重新创建资源

按以下顺序创建资源（保证依赖关系）：

1. ConfigMaps（可能被其他资源引用）
2. Secrets（可能被其他资源引用）
3. PVCs（等待 10 秒让其绑定）
4. Services
5. Deployments
6. StatefulSets
7. DaemonSets
8. Jobs
9. CronJobs

### 3. 恢复全局 PVs

先于命名空间资源恢复全局 PVs，确保 PVCs 可以正确绑定。

## 代码使用示例

### 备份示例

```go
package main

import (
	"github.com/goodrain/rainbond-recovery/pkg/config"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/sirupsen/logrus"
)

func backupExample() {
	// 1. 加载配置
	cfg := config.LoadK8sConfig()

	// 2. 创建 K8s 导出器
	exporter, err := service.NewK8sExporterV2("", regionDB, cfg)
	if err != nil {
		logrus.Fatalf("Failed to create K8s exporter: %v", err)
	}

	// 3. 导出所有资源
	resources, err := exporter.ExportAllResources("region-uuid")
	if err != nil {
		logrus.Fatalf("Failed to export resources: %v", err)
	}

	// 4. 打印统计信息
	logrus.Info(resources.ExportSummary())

	// 5. 导出为 YAML 文件（按命名空间）
	yamlFiles, err := exporter.ExportToYAMLByNamespace(resources)
	if err != nil {
		logrus.Fatalf("Failed to export to YAML: %v", err)
	}

	// 6. 保存文件
	for ns, yamlContent := range yamlFiles {
		filename := fmt.Sprintf("k8s/%s.yaml", ns)
		// 保存到文件或打包到备份包中...
	}
}
```

### 恢复示例

```go
package main

import (
	"github.com/goodrain/rainbond-recovery/pkg/config"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/sirupsen/logrus"
)

func restoreExample() {
	// 1. 加载配置
	cfg := config.LoadK8sConfig()

	// 2. 创建 K8s 恢复器
	restorer, err := service.NewK8sRestorerV2("", cfg)
	if err != nil {
		logrus.Fatalf("Failed to create K8s restorer: %v", err)
	}

	// 3. 加载备份的资源（从文件或备份包中）
	resources := loadBackupResources() // 自定义实现

	// 4. 配置恢复选项
	opts := &service.K8sRestoreOptionsV2{
		FullOverwrite: true,  // 全量覆盖
		DryRun:        false, // 实际执行
		DeleteTimeout: 5 * time.Minute,
	}

	// 5. 执行恢复
	result, err := restorer.RestoreResources(resources, opts)
	if err != nil {
		logrus.Fatalf("Failed to restore resources: %v", err)
	}

	// 6. 打印结果
	stats := result.GetRestoreStats()
	logrus.Infof("Restore completed:")
	logrus.Infof("  - Namespaces processed: %d", stats.NamespaceProcessed)
	logrus.Infof("  - Namespaces skipped: %d", stats.NamespaceSkipped)
	logrus.Infof("  - Resources deleted: %d", stats.TotalDeleted)
	logrus.Infof("  - Resources created: %d", stats.TotalCreated)
	logrus.Infof("  - Duration: %v", stats.Duration)
	logrus.Infof("  - Warnings: %d", stats.WarningCount)
	logrus.Infof("  - Errors: %d", stats.ErrorCount)

	// 打印错误和警告
	for _, err := range result.Errors {
		logrus.Errorf("Error: %s", err)
	}
	for _, warn := range result.Warnings {
		logrus.Warnf("Warning: %s", warn)
	}
}
```

## 资源清理规则

### 自动清理的字段

所有导出的资源会自动清理以下字段：

- `metadata.resourceVersion`
- `metadata.uid`
- `metadata.selfLink`
- `metadata.creationTimestamp`
- `metadata.generation`
- `metadata.managedFields`
- `metadata.ownerReferences`
- `status`（所有资源的 status 字段）

### 特殊处理

**Service**：
- 清理 `spec.clusterIP`（除非是 Headless Service）
- 清理 `spec.clusterIPs`

**PVC**：
- 清理 PV 绑定相关的 annotations
- 恢复时清理 `spec.volumeName`，让 K8s 重新绑定

**PV**：
- 清理 `spec.claimRef`，让 K8s 重新绑定
- 清理绑定相关的 annotations

**Job**：
- 清理 `spec.selector`（让 K8s 重新生成）

**Secret**：
- 跳过 ServiceAccount token secrets（这些由 K8s 自动生成）

## 注意事项

### 1. 排除命名空间的重要性

**必须排除备份恢复插件所在的命名空间**，否则：
- 备份时可能会备份插件自己的资源
- 恢复时可能会删除正在运行的备份恢复插件，导致恢复中断

### 2. 全量覆盖的影响

全量覆盖模式会**删除命名空间下的所有资源**，包括：
- 未在备份中的资源也会被删除
- 正在运行的应用会被中断
- 所有 Pods 会被重新创建

**建议**：
- 在生产环境执行恢复前，先在测试环境验证
- 使用 `DryRun: true` 选项预览将要执行的操作
- 确保有最新的备份

### 3. 资源依赖关系

恢复时会按照正确的顺序创建资源，但某些情况下仍可能出现问题：

- **PVC 绑定延迟**：PVC 可能需要一些时间才能绑定到 PV，Pod 启动时会等待
- **镜像拉取**：恢复后的 Pod 需要重新拉取镜像
- **初始化脚本**：StatefulSet 和 Deployment 的初始化脚本会重新执行

### 4. 数据持久化

K8s 资源备份**不包含 PV 中的数据**，只备份资源定义。要完整恢复数据，需要：

- 使用 Velero 等工具备份 PV 数据
- 或者使用存储系统的快照功能
- 或者在应用层面进行数据备份

### 5. 跨集群恢复

如果要恢复到不同的集群，需要注意：

- **存储类（StorageClass）**：目标集群需要有相同的 StorageClass
- **镜像仓库**：确保目标集群可以访问备份中引用的镜像
- **LoadBalancer IP**：LoadBalancer Service 的 IP 会变化
- **Ingress**：Ingress 的配置可能需要调整
- **节点选择器**：nodeSelector 和 affinity 可能需要更新

## 性能优化

### 备份性能

- **并发导出**：可以并发导出多个命名空间的资源
- **增量备份**：未来可以支持增量备份，只备份变化的资源
- **压缩**：YAML 文件使用 gzip 压缩

### 恢复性能

- **批量删除**：使用 DeleteCollection API 批量删除资源
- **并行创建**：可以并行创建不同命名空间的资源
- **超时控制**：设置合理的删除超时时间

## 故障排除

### 恢复卡住

如果恢复过程卡住，可能的原因：

1. **Pods 无法删除**：检查是否有 finalizers 阻止删除
2. **PVC 无法删除**：检查是否有 Pod 正在使用
3. **PV 绑定失败**：检查 StorageClass 是否存在

解决方法：
```bash
# 强制删除 Pod
kubectl delete pod <pod-name> -n <namespace> --force --grace-period=0

# 移除 finalizers
kubectl patch pvc <pvc-name> -n <namespace> -p '{"metadata":{"finalizers":null}}'
```

### 资源创建失败

如果资源创建失败，检查日志中的错误信息：

- **镜像拉取失败**：确保镜像仓库可访问
- **存储类不存在**：创建相应的 StorageClass
- **资源配额超限**：调整 ResourceQuota
- **RBAC 权限不足**：检查 ServiceAccount 权限

## 升级指南

### 从 V1 升级到 V2

V1 版本只备份 PVC 和 PV，V2 版本备份完整的工作负载资源。

**升级步骤**：

1. 更新代码，使用 `NewK8sExporterV2` 和 `NewK8sRestorerV2`
2. 设置 `EXCLUDE_NAMESPACES` 环境变量
3. 测试新的备份流程
4. 旧的备份文件仍然可以用 V1 的恢复器恢复

**不兼容变更**：

- 备份文件格式变化：V2 按命名空间组织 YAML 文件
- 数据结构变化：`K8sResources` 变为 `K8sResourcesV2`
- API 接口变化：新的导出和恢复方法

## 未来改进

### 计划功能

1. **增量备份**：只备份变化的资源，减少备份时间和存储空间
2. **数据备份**：集成 Velero 或其他工具备份 PV 数据
3. **跨集群迁移**：自动调整配置以适应目标集群
4. **资源过滤**：支持更灵活的资源过滤规则
5. **备份验证**：备份后自动验证备份文件的完整性
6. **恢复验证**：恢复后自动检查资源状态
7. **性能监控**：记录备份恢复的性能指标
8. **Web UI**：提供图形化界面管理备份恢复

## 参考资料

- [Kubernetes API 文档](https://kubernetes.io/docs/reference/kubernetes-api/)
- [Velero 备份原理](https://velero.io/docs/)
- [Rainbond 架构文档](https://www.rainbond.com/docs/)
