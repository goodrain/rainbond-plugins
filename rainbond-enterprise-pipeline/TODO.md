# Rainbond 流水线服务 - 待实现功能清单

**最后更新**: 2026-01-26

---

## ✅ 已完成功能

### 核心架构
- [x] API 服务基础框架（Echo + GORM）
- [x] Operator 基础框架（Kubebuilder）
- [x] Executor 基础框架
- [x] 数据库表结构（workflow_templates, workflow_executions）
- [x] Kubernetes CRD 定义（Workflow CR）

### 流水线模板管理
- [x] 创建流水线模板（含触发器配置）
- [x] 查询流水线模板列表（分页、搜索）
- [x] 查询流水线模板详情
- [x] 更新流水线模板
- [x] 删除流水线模板（软删除）
- [x] YAML 导入/导出

### 流水线执行
- [x] 手动触发执行
- [x] 创建 Workflow CR
- [x] Operator 监听 CR 并创建 Executor Job
- [x] Executor 按阶段顺序执行
- [x] 支持串行/并行任务执行
- [x] 实时更新执行状态到 CR
- [x] 查询执行详情（配置+状态合并）
- [x] 查询执行历史列表
- [x] 取消执行（优雅停止）
- [x] 模板快照（历史执行保留原始配置）

### 监控与日志
- [x] 实时日志流（Server-Sent Events）
- [x] 历史日志查询

### 部署
- [x] Docker 镜像构建
- [x] 镜像推送到阿里云仓库
- [x] 跨平台构建支持（ARM64/AMD64）

### 文档
- [x] API 完整文档
- [x] API 快速参考指南
- [x] 设计文档

---

## ❌ 待实现功能

## 1. 任务类型实现（核心）

目前所有任务类型都只是模拟执行（sleep 2秒），需要实现真实的执行逻辑。

### 1.1 Deploy 任务 - 部署

**优先级**: 🔴 高（核心功能）

**配置项**:
```json
{
  "team": "team-1",
  "templateId": "template-123",
  "applicationName": "frontend-web-20260126"
}
```

**需要实现**:
- [ ] 调用 Rainbond API 进行应用部署
- [ ] 支持部署失败重试机制
- [ ] 部署状态实时反馈
- [ ] 部署超时控制
- [ ] 部署日志收集

**依赖**:
- Rainbond API 客户端封装
- Rainbond API 认证机制
- 团队、模版、应用的 ID 映射关系

---

### 1.2 Notification 任务 - 通知

**优先级**: 🟡 中（辅助功能，相对简单）

**配置项**:
```json
{
  "channel": "feishu",
  "content": "部署完成，请验收",
  "receivers": "user1@example.com,user2@example.com"
}
```

**需要实现**:
- [ ] 钉钉 Webhook 通知
- [ ] 飞书 Webhook 通知
- [ ] 企业微信 Webhook 通知
- [ ] 邮件通知（SMTP）
- [ ] 通知模板支持（变量替换）
- [ ] 通知失败重试

**依赖**:
- 各通知渠道的 Webhook 配置
- SMTP 服务器配置（邮件通知）

---

### 1.3 Approval 任务 - 人工审核

**优先级**: 🟡 中（重要但复杂）

**配置项**:
```json
{
  "channel": "rainbond",
  "approvers": ["user-1", "user-2"],
  "requiredCount": 1,
  "description": "请审批生产环境发布",
  "timeout": 60
}
```

**需要实现**:
- [ ] 审批任务创建（存储到数据库）
- [ ] 审批 API 接口（前端调用）
  - [ ] 查询待审批任务
  - [ ] 提交审批（通过/拒绝）
- [ ] 审批状态轮询机制（Executor 等待审批）
- [ ] 多人审批逻辑（通过所需人数）
- [ ] 超时自动拒绝
- [ ] 审批通知（发送给审批人）
- [ ] 审批历史记录

**依赖**:
- 新增数据库表：`approval_tasks`
- 审批 API 接口（前端展示审批页面）
- 通知服务（通知审批人）

**数据库表结构建议**:
```sql
CREATE TABLE approval_tasks (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    workflow_cr_name VARCHAR(255) NOT NULL,
    stage_index INT NOT NULL,
    task_index INT NOT NULL,
    channel VARCHAR(50) NOT NULL,
    approvers JSON NOT NULL,
    required_count INT NOT NULL,
    description TEXT,
    timeout INT,
    status VARCHAR(50) DEFAULT 'pending',
    approved_by JSON,
    rejected_by JSON,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP,
    completed_at TIMESTAMP
);
```

---

### 1.4 Canary 任务 - 灰度发布

**优先级**: 🔴 高（核心功能，复杂）

**首个灰度任务配置**:
```json
{
  "canaryType": "first",
  "team": "team-1",
  "application": "app-1",
  "domain": "domain-1",
  "templateId": "template-1",
  "percentage": 20
}
```

**非首个灰度任务配置**:
```json
{
  "canaryType": "follow",
  "referenceTaskId": "task-xxx-xxx",
  "percentage": 60
}
```

**需要实现**:
- [ ] 调用 Rainbond API 进行流量切换
- [ ] 首个灰度任务：创建新版本 + 设置初始流量
- [ ] 非首个灰度任务：引用首个任务并调整流量百分比
- [ ] 灰度状态存储（用于回滚）
- [ ] 灰度验证机制（可选）

**依赖**:
- Rainbond API 灰度发布支持
- 域名、应用、流量配置的 API

---

### 1.5 Canary Rollback 任务 - 灰度回滚

**优先级**: 🟡 中（依赖灰度发布）

**配置项**:
```json
{
  "referenceTaskId": "task-canary-xxx",
  "referenceTaskName": "灰度发布 20%"
}
```

**需要实现**:
- [ ] 查找引用的灰度任务执行记录
- [ ] 调用 Rainbond API 回滚流量（切回旧版本）
- [ ] 清理灰度部署的资源

**依赖**:
- Canary 任务执行记录存储
- Rainbond API 流量回滚支持

---

## 2. 触发器实现

### 2.1 定时触发器（Schedule）

**优先级**: 🔴 高（核心功能）

**配置项**:
```json
{
  "type": "schedule",
  "name": "每日定时部署",
  "enabled": true,
  "config": {
    "cron": "0 2 * * *",
    "timezone": "Asia/Shanghai"
  }
}
```

**需要实现**:
- [ ] 触发器调度器（TriggerScheduler）
  - [ ] 使用 `robfig/cron` 库
  - [ ] 启动时加载所有启用的定时触发器
  - [ ] 支持动态添加/删除定时任务
  - [ ] 支持启用/禁用触发器
- [ ] 定时任务执行逻辑
  - [ ] 到达时间时自动调用 `ExecuteWorkflow`
  - [ ] 记录触发历史
- [ ] 容错机制
  - [ ] 服务重启后恢复定时任务
  - [ ] 任务执行失败告警

**实现位置**:
- `rbd-pipeline-api/internal/service/trigger_scheduler.go`
- `rbd-pipeline-api/cmd/api/main.go`（启动调度器）

---

### 2.2 模版版本触发器（Template Version）

**优先级**: 🟡 中（需要 Rainbond 平台集成）

**配置项**:
```json
{
  "type": "template_version",
  "name": "模版更新自动部署",
  "enabled": true,
  "config": {
    "templateId": "tpl-001",
    "templateName": "Web应用模版",
    "autoTrigger": true
  }
}
```

**需要实现**:
- [ ] 监听 Rainbond 模版版本更新事件
  - [ ] Webhook 接收（Rainbond 推送）
  - [ ] 轮询检查（备选方案）
- [ ] 版本变更检测逻辑
- [ ] 自动触发流水线执行

**依赖**:
- Rainbond 平台提供模版版本更新通知机制（Webhook 或 API）

**实现位置**:
- `rbd-pipeline-api/internal/api/handler/webhook.go`（接收 Webhook）
- `rbd-pipeline-api/internal/service/template_version_watcher.go`（监听服务）

---

### 2.3 Webhook 触发器（扩展）

**优先级**: 🟢 低（可选扩展）

**配置项**:
```json
{
  "type": "webhook",
  "name": "外部系统触发",
  "enabled": true,
  "config": {
    "secret": "webhook-secret-token",
    "allowedIPs": ["192.168.1.0/24"]
  }
}
```

**需要实现**:
- [ ] Webhook 接收接口
- [ ] Secret 验证
- [ ] IP 白名单验证
- [ ] 自动触发流水线

**实现位置**:
- `POST /api/v1/webhooks/:uuid`

---

## 3. 日志存储（历史日志）

**优先级**: 🟡 中（当前只支持实时日志）

**当前状态**:
- ✅ 实时日志：通过 K8s Pod Logs API 流式获取
- ❌ 历史日志：执行完成后日志丢失（Pod 被删除）

**需要实现**:
- [ ] 日志收集机制
  - [ ] 方案 1：Executor Pod 日志上传到对象存储（S3/OSS/MinIO）
  - [ ] 方案 2：通过 DaemonSet 收集日志（Fluentd/Filebeat）
- [ ] 日志存储
  - [ ] 对象存储配置（S3/OSS/MinIO）
  - [ ] 日志路径规范：`s3://logs/workflows/{execution-id}/executor.log`
- [ ] 历史日志查询 API
  - [ ] 从对象存储下载日志
  - [ ] 日志分页/切片（大文件）

**依赖**:
- 对象存储服务（S3/阿里云 OSS/MinIO）
- 日志收集组件（可选）

**实现位置**:
- `rbd-pipeline-executor/internal/logger/s3_uploader.go`
- `rbd-pipeline-api/internal/service/log_service.go`

---

## 4. 权限与认证

**优先级**: 🟡 中（企业级功能）

**需要实现**:
- [ ] 用户认证
  - [ ] 集成 Rainbond 用户系统
  - [ ] JWT Token 认证
- [ ] 权限控制
  - [ ] 流水线模板级别的权限（创建/编辑/删除/执行）
  - [ ] 团队级别的隔离
  - [ ] RBAC 角色管理
- [ ] 审计日志
  - [ ] 记录所有操作（谁在什么时候做了什么）

**实现位置**:
- `rbd-pipeline-api/internal/middleware/auth.go`
- `rbd-pipeline-api/internal/service/auth_service.go`

---

## 5. 监控与告警

**优先级**: 🟢 低（可观测性增强）

**需要实现**:
- [ ] Prometheus 指标导出
  - [ ] 流水线执行成功/失败计数
  - [ ] 执行时长分布
  - [ ] 任务失败率
- [ ] 告警规则
  - [ ] 流水线执行失败告警
  - [ ] 执行超时告警
  - [ ] 审批超时告警
- [ ] Grafana 仪表盘
  - [ ] 流水线执行趋势
  - [ ] 任务成功率
  - [ ] 执行时长统计

**实现位置**:
- `rbd-pipeline-api/internal/metrics/prometheus.go`

---

## 6. 高级功能（扩展）

### 6.1 任务重试机制

**优先级**: 🟢 低

**需要实现**:
- [ ] 任务级别重试配置
- [ ] 失败自动重试
- [ ] 重试次数限制
- [ ] 重试间隔策略（指数退避）

---

### 6.2 条件执行

**优先级**: 🟢 低

**需要实现**:
- [ ] 任务执行条件表达式
- [ ] 根据前置任务结果决定是否执行

**示例**:
```json
{
  "condition": "{{stage.0.task.0.status}} == 'Succeeded'"
}
```

---

### 6.3 并发执行限制

**优先级**: 🟢 低

**需要实现**:
- [ ] 全局并发限制（最多同时执行 N 个流水线）
- [ ] 模板级并发限制（同一模板最多同时执行 M 个）

---

### 6.4 执行队列

**优先级**: 🟢 低

**需要实现**:
- [ ] 超过并发限制时排队等待
- [ ] 队列优先级
- [ ] 队列可视化

---

### 6.5 分布式追踪

**优先级**: 🟢 低

**需要实现**:
- [ ] 集成 Jaeger/Zipkin
- [ ] 流水线执行链路追踪
- [ ] 跨服务调用追踪

---

## 7. 测试与质量保障

**优先级**: 🟡 中

**需要实现**:
- [ ] 单元测试
  - [ ] API Service 单元测试
  - [ ] Executor 单元测试
- [ ] 集成测试
  - [ ] 端到端流水线执行测试
- [ ] 性能测试
  - [ ] 并发执行压力测试
  - [ ] 数据库查询性能优化

---

## 8. 部署与运维

### 8.1 Helm Charts

**优先级**: 🟡 中

**需要实现**:
- [ ] Helm Chart 编写
  - [ ] API Service Deployment
  - [ ] Operator Deployment
  - [ ] RBAC 配置
  - [ ] ServiceAccount 配置
  - [ ] ConfigMap/Secret 管理
- [ ] 一键部署脚本
- [ ] 升级策略

**实现位置**:
- `deploy/helm/rbd-pipeline/`

---

### 8.2 备份与恢复

**优先级**: 🟢 低

**需要实现**:
- [ ] 数据库备份
- [ ] 流水线配置导出/导入
- [ ] 灾难恢复方案

---

## 9. 前端集成

**优先级**: 🔴 高（前端已完成，需要联调）

**需要实现**:
- [ ] API 联调
  - [ ] 验证所有接口返回格式
  - [ ] 修复前后端数据结构不一致
- [ ] 前端部署
  - [ ] 前端打包构建
  - [ ] 集成到 Rainbond 控制台

---

## 实施优先级建议

### Phase 1: 核心功能（1-2 周）
1. ✅ 基础架构（已完成）
2. ✅ 流水线模板管理（已完成）
3. ✅ 手动执行（已完成）
4. 🔴 **Deploy 任务实现**
5. 🔴 **定时触发器实现**

### Phase 2: 辅助功能（1 周）
6. 🟡 Notification 任务实现
7. 🟡 历史日志存储
8. 🟡 Helm Charts 部署

### Phase 3: 高级功能（1-2 周）
9. 🟡 Approval 任务实现
10. 🟡 Canary 任务实现
11. 🟡 Canary Rollback 任务实现

### Phase 4: 扩展功能（持续迭代）
12. 🟢 模版版本触发器
13. 🟢 权限与认证
14. 🟢 监控与告警
15. 🟢 高级功能扩展

---

## 技术栈依赖清单

### 已使用
- ✅ Go 1.23
- ✅ Echo Web 框架
- ✅ GORM ORM
- ✅ Kubernetes client-go
- ✅ Kubebuilder
- ✅ MySQL/PostgreSQL/SQLite
- ✅ Docker
- ✅ logrus 日志库

### 待引入
- ⏳ robfig/cron - 定时任务调度
- ⏳ AWS SDK / 阿里云 OSS SDK - 对象存储
- ⏳ Prometheus client - 监控指标
- ⏳ go-redis - Redis 缓存（可选）
- ⏳ Jaeger client - 分布式追踪（可选）

---

**注意**:
- 🔴 高优先级 - 核心功能，必须实现
- 🟡 中优先级 - 重要功能，建议实现
- 🟢 低优先级 - 扩展功能，可选实现
