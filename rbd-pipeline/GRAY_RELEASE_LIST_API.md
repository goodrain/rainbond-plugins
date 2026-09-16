# 灰度发布列表���询接口文档

## 接口信息

**接口名称**: 查询团队下的灰度发布列表

**请求方法**: GET

**请求路径**: `/api/v1/teams/{team_id}/regions/{region_name}/gray-releases`

**功能说明**: 查询指定团队下所有灰度发布记录，支持按状态筛选。该接口会调用 Rainbond API 获取实时的灰度发布数据。

---

## 请求参数

### 路径参数

| 参数名      | 类型   | 必填 | 说明         | 示例值  |
| ----------- | ------ | ---- | ------------ | ------- |
| team_id     | string | 是   | 团队ID       | default |
| region_name | string | 是   | 数据中心名称 | default |

### 查询参数

| 参数名 | 类型   | 必填 | 说明     | 可选值                                                         |
| ------ | ------ | ---- | -------- | -------------------------------------------------------------- |
| status | string | 否   | 状态筛选 | `active` - 灰度中<br>`completed` - 已完成<br>`cancelled` - 已取消 |

---

## 请求示例

```bash
# 查询所有灰度发布
curl -X GET "http://your-domain/api/v1/teams/default/regions/default/gray-releases"

# 只查询活跃的灰度发布
curl -X GET "http://your-domain/api/v1/teams/default/regions/default/gray-releases?status=active"

# 查询已完成的灰度发布
curl -X GET "http://your-domain/api/v1/teams/default/regions/default/gray-releases?status=completed"
```

---

## 返回数据结构

### 成功响应

**HTTP状态码**: 200 OK

```json
{
  "code": 200,
  "msg": "success",
  "data": [
    {
      "id": 1,
      "app_id": 14,
      "app_name": "我的应用",
      "template_id": "wordpress-5.8",
      "template_name": "WordPress博客",
      "template_version": "5.8.0",
      "domain_name": "blog.example.com",
      "gray_ratio": 30,
      "status": "active",
      "service_mappings": [
        {
          "original_service_id": "9a3f2c1b-4d5e-6f7a-8b9c-0d1e2f3a4b5c",
          "original_service_cname": "wordpress-web",
          "original_service_alias": "wordpress-web-v1",
          "gray_service_id": "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
          "gray_service_cname": "wordpress-web",
          "gray_service_alias": "wordpress-web-v2"
        },
        {
          "original_service_id": "2b3c4d5e-6f7a-8b9c-0d1e-2f3a4b5c6d7e",
          "original_service_cname": "mysql",
          "original_service_alias": "mysql-v1",
          "gray_service_id": "3c4d5e6f-7a8b-9c0d-1e2f-3a4b5c6d7e8f",
          "gray_service_cname": "mysql",
          "gray_service_alias": "mysql-v2"
        }
      ],
      "create_time": "2026-01-29 10:00:00",
      "update_time": "2026-01-29 10:30:00"
    }
  ]
}
```

---

## 返回字段说明

### 顶层字段

| 字段 | 类型    | 说明                   |
| ---- | ------- | ---------------------- |
| code | integer | 响应状态码，200表示成功 |
| msg  | string  | 响应消息标识           |
| data | array   | 灰度发布记录列表       |

### 列表项字段

| 字段             | 类型    | 说明                                                     |
| ---------------- | ------- | -------------------------------------------------------- |
| id               | integer | 灰度发布记录ID                                          |
| app_id           | integer | 应用ID                                                  |
| app_name         | string  | 应用名称                                                |
| template_id      | string  | 模板ID（group_key）                                     |
| template_name    | string  | 模板名称                                                |
| template_version | string  | 模板版本                                                |
| domain_name      | string  | 灰度发布使用的域名                                      |
| gray_ratio       | integer | 灰度比例（0-100），表示新版本流量占比                   |
| status           | string  | 状态：`active`-灰度中，`completed`-已完成，`cancelled`-已取消 |
| service_mappings | array   | 服务映射关系列表（详见下表）                            |
| create_time      | string  | 创建时间，格式：YYYY-MM-DD HH:MM:SS                     |
| update_time      | string  | 更新时间，格式：YYYY-MM-DD HH:MM:SS                     |

### service_mappings 字段说明

| 字段                   | 类型   | 说明                       |
| ---------------------- | ------ | -------------------------- |
| original_service_id    | string | 原始服务ID                 |
| original_service_cname | string | 原始服务名称（服务组件名）  |
| original_service_alias | string | 原始服务别名               |
| gray_service_id        | string | 灰度服务ID                 |
| gray_service_cname     | string | 灰度服务名称（服务组件名）  |
| gray_service_alias     | string | 灰度服务别名               |

---

## 错误响应

### HTTP状态码: 400 Bad Request

```json
{
  "code": 400,
  "msg": "team_id is required"
}
```

### HTTP状态码: 500 Internal Server Error

```json
{
  "code": 500,
  "msg": "Rainbond API error: code=500, msg=internal error, msg_show=查询失败"
}
```

---

## 业务说明

### 1. 灰度比例 (gray_ratio)

- **值范围**：0-100
- **含义**：表示新版本（灰度版本）的流量占比
- **示例**：gray_ratio=30 表示 30% 流量到灰度版本，70% 到原始版本

### 2. 服务映射 (service_mappings)

- 记录了原始服务和灰度服务的对应关系
- 通过 service_cname（服务组件名）进行匹配
- 一个灰度发布可能包含多个服务组件（如：web、mysql、redis 等）

### 3. 状态说明

| 状态      | 说明                                   |
| --------- | -------------------------------------- |
| active    | 灰度发布进行中，两个版本同时运行        |
| completed | 灰度发布已完成，可能已全量切换到新版本  |
| cancelled | 灰度发布已取消                         |

### 4. 架构说明

- 该接口本身不存储灰度发布数据
- 直接调用 Rainbond API (`/v1/teams/{team_id}/regions/{region_name}/gray-releases`) 获取实时数据
- 配置要求：
  - 需要配置 `RAINBOND_API_URL` 环境变量（默认：`http://rbd-app-ui.rbd-system.svc.cluster.local:7070`）
  - 需要配置 `RAINBOND_API_TOKEN` 环境变量（Rainbond API 认证令牌）

### 5. 典型使用场景

- 前端展示当前进行中的灰度发布列表
- 查看某个应用有哪些灰度发布
- 获取灰度发布的详细服务映射关系
- 监控灰度发布的流量分配情况

---

## 配置要求

该接口需要在启动 Pipeline API 时配置以下环境变量：

| 环境变量           | 说明                       | 默认值                                                |
| ------------------ | -------------------------- | ----------------------------------------------------- |
| RAINBOND_API_URL   | Rainbond API 地址          | `http://rbd-app-ui.rbd-system.svc.cluster.local:7070` |
| RAINBOND_API_TOKEN | Rainbond API 认证令牌      | 无（必填）                                            |

---

## 相关接口

- **创建灰度发布**（Rainbond原生）：`POST /v1/teams/{team_id}/regions/{region_name}/apps/{app_id}/gray-release`
- **调整灰度比例**（Rainbond原生）：`PUT /v1/teams/{team_id}/regions/{region_name}/apps/{app_id}/gray-ratio`
