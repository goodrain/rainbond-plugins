# Postman API 测试指南

本文档介绍如何使用 Postman 测试 Rainbond Pipeline API。

## 文件说明

项目提供了两个 Postman 文件：

1. **postman_collection.json** - API 接口集合，包含所有接口定义和示例请求
2. **postman_environment.json** - 环境变量配置，方便切换不同环境

## 快速开始

### 1. 导入 Collection

1. 打开 Postman
2. 点击 **Import** 按钮
3. 选择 `postman_collection.json` 文件
4. 导入成功后，左侧会显示 "Rainbond Pipeline API" 集合

### 2. 导入 Environment（可选）

1. 点击 Postman 左上角的 **Environments**
2. 点击 **Import**
3. 选择 `postman_environment.json` 文件
4. 在右上角环境选择器中选择 "RBD Pipeline - Local"

### 3. 配置环境变量

在环境变量中设置：

| 变量名 | 说明 | 示例值 |
|--------|------|--------|
| `baseUrl` | API 服务地址 | `http://localhost:8080` |
| `templateUuid` | 流水线模板 UUID | 创建模板后自动获取 |
| `executionId` | 执行 ID | 触发执行后自动获取 |
| `triggerId` | 触发器 ID | 创建模板后自动获取 |

## API 接口分组

### Health Check

- **GET /health** - 健康检查

### Workflow Templates（流水线模板管理）

- **POST /api/v1/workflows/templates** - 创建流水线模板
- **GET /api/v1/workflows/templates** - 查询模板列表
- **GET /api/v1/workflows/templates/:uuid** - 查询模板详情
- **PUT /api/v1/workflows/templates/:uuid** - 更新模板
- **DELETE /api/v1/workflows/templates/:uuid** - 删除模板
- **POST /api/v1/workflows/templates/import** - YAML 导入
- **GET /api/v1/workflows/templates/:uuid/export** - YAML 导出

### Workflow Executions（流水线执行管理）

- **POST /api/v1/workflows/templates/:uuid/execute** - 触发执行
- **POST /api/v1/workflows/executions/:id/cancel** - 取消执行
- **GET /api/v1/workflows/templates/:uuid/executions** - 查询执行历史
- **GET /api/v1/workflows/executions/:id** - 查询执行详情
- **GET /api/v1/workflows/executions/:id/logs** - 获取日志
- **GET /api/v1/workflows/executions/:id/logs?follow=true** - 实时日志流

### Triggers（触发器管理）

- **GET /api/v1/workflows/templates/:uuid/triggers** - 查询触发器列表
- **PUT /api/v1/workflows/triggers/:id** - 更新触发器

## 使用流程示例

### 1. 创建流水线模板

**请求**：POST /api/v1/workflows/templates

```json
{
  "name": "生产环境部署",
  "description": "自动化部署微服务应用到生产环境",
  "stages": [
    {
      "name": "开发环境部署",
      "taskLayout": "parallel",
      "tasks": [
        {
          "type": "deploy",
          "name": "部署前端",
          "config": {
            "team": "team-1",
            "templateId": "template-2",
            "applicationName": "frontend-web"
          }
        }
      ]
    }
  ]
}
```

**响应**：
```json
{
  "code": 200,
  "message": "success",
  "data": {
    "uuid": "wf-tpl-1a2b3c4d",
    "id": 1,
    "name": "生产环境部署"
  }
}
```

**操作**：复制响应中的 `uuid`，设置到环境变量 `templateUuid`

### 2. 查询模板详情

**请求**：GET /api/v1/workflows/templates/{{templateUuid}}

自动使用环境变量中的 `templateUuid`

### 3. 触发执行

**请求**：POST /api/v1/workflows/templates/{{templateUuid}}/execute

```json
{
  "triggeredBy": "张三",
  "parameters": {
    "version": "v1.2.3"
  }
}
```

**响应**：
```json
{
  "code": 200,
  "data": {
    "executionId": "exec-20240115-001",
    "workflowCrName": "workflow-exec-1a2b3c4d-20240115-143000",
    "status": "Pending"
  }
}
```

**操作**：复制响应中的 `executionId`，设置到环境变量

### 4. 查询执行状态

**请求**：GET /api/v1/workflows/executions/{{executionId}}

查看实时执行状态和各阶段进度

### 5. 获取实时日志

**请求**：GET /api/v1/workflows/executions/{{executionId}}/logs?follow=true

使用 Server-Sent Events (SSE) 获取实时日志流

## 环境配置

### 本地开发环境

```json
{
  "baseUrl": "http://localhost:8080"
}
```

### Kubernetes 测试环境

```json
{
  "baseUrl": "http://rbd-pipeline-api.rbd-pipeline.svc.cluster.local:8080"
}
```

### 生产环境

```json
{
  "baseUrl": "https://pipeline.example.com"
}
```

## 自动化测试（可选）

可以为每个请求添加 Tests 脚本，实现自动化测试：

### 示例 1：创建模板后自动保存 UUID

在 "Create Workflow Template" 的 Tests 标签页添加：

```javascript
// 检查响应状态
pm.test("Status code is 200", function () {
    pm.response.to.have.status(200);
});

// 检查响应格式
pm.test("Response has uuid", function () {
    var jsonData = pm.response.json();
    pm.expect(jsonData.data).to.have.property('uuid');
});

// 自动保存 templateUuid 到环境变量
var jsonData = pm.response.json();
if (jsonData.data && jsonData.data.uuid) {
    pm.environment.set("templateUuid", jsonData.data.uuid);
    console.log("Template UUID saved: " + jsonData.data.uuid);
}
```

### 示例 2：触发执行后自动保存执行 ID

在 "Execute Workflow" 的 Tests 标签页添加：

```javascript
pm.test("Status code is 200", function () {
    pm.response.to.have.status(200);
});

pm.test("Response has executionId", function () {
    var jsonData = pm.response.json();
    pm.expect(jsonData.data).to.have.property('executionId');
});

// 自动保存 executionId
var jsonData = pm.response.json();
if (jsonData.data && jsonData.data.executionId) {
    pm.environment.set("executionId", jsonData.data.executionId);
    console.log("Execution ID saved: " + jsonData.data.executionId);
}
```

### 示例 3：检查执行状态

在 "Get Execution Details" 的 Tests 标签页添加：

```javascript
pm.test("Status code is 200", function () {
    pm.response.to.have.status(200);
});

pm.test("Execution has valid phase", function () {
    var jsonData = pm.response.json();
    var validPhases = ["Pending", "Running", "Succeeded", "Failed", "Cancelled"];
    pm.expect(validPhases).to.include(jsonData.data.phase);
});

pm.test("Execution has stages", function () {
    var jsonData = pm.response.json();
    pm.expect(jsonData.data.stages).to.be.an('array');
    pm.expect(jsonData.data.stages.length).to.be.above(0);
});
```

## Collection Runner

使用 Collection Runner 可以批量运行所有接口测试：

1. 点击 Collection 右侧的 **Run** 按钮
2. 选择要运行的请求
3. 选择环境
4. 点击 **Run Rainbond Pipeline API**
5. 查看测试结果

## 常见问题

### 1. 如何切换环境？

点击 Postman 右上角的环境选择器，选择对应的环境（如 Local、Test、Production）。

### 2. 变量未自动替换？

确保：
- 已选择正确的环境
- 变量名称正确（区分大小写）
- 变量值已设置

### 3. 如何查看 SSE 日志流？

Postman 对 Server-Sent Events 支持有限，建议使用：
- **curl**：`curl -N http://localhost:8080/api/v1/workflows/executions/:id/logs?follow=true`
- **浏览器**：直接访问 URL
- **专用 SSE 客户端工具**

### 4. 如何调试请求？

1. 打开 Postman Console（View -> Show Postman Console）
2. 查看请求详情、响应头、响应体
3. 检查 console.log 输出

## API 文档生成

Postman 可以自动生成 API 文档：

1. 点击 Collection 右侧的 **...** 按钮
2. 选择 **View Documentation**
3. 点击 **Publish** 生成在线文档（可选）

## 导出和分享

### 导出 Collection

1. 右键点击 Collection
2. 选择 **Export**
3. 选择格式（推荐 Collection v2.1）
4. 保存文件

### 分享给团队

1. 将 `postman_collection.json` 和 `postman_environment.json` 提交到 Git 仓库
2. 团队成员导入即可使用
3. 或使用 Postman Team Workspace 进行协作

## 更多资源

- [API 设计文档](./DEPLOYMENT.md)
- [数据库配置](./DATABASE.md)
- [配置指南](./CONFIGURATION.md)
- [Postman 官方文档](https://learning.postman.com/docs/)
