# Rainbond Source Scan API 文档

## 基础信息

- **Base URL**: `http://localhost:8080/api/v1`
- **Content-Type**: `application/json`

---

## 1. 开启代码扫描

### 接口说明
为指定组件开启代码质量扫描。

### 请求信息
- **URL**: `/components`
- **Method**: `POST`

### 请求参数

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| component_id | string | 是 | 组件ID |
| component_name | string | 是 | 组件名称 |

### 请求示例

```json
{
  "component_id": "my-component",
  "component_name": "My Application"
}
```

### 响应参数

| 参数名 | 类型 | 说明 |
|--------|------|------|
| code | int | 响应状态码 |
| message | string | 响应消息 |
| data | object | 组件信息 |
| data.id | int | 数据库记录ID |
| data.component_id | string | 组件ID |
| data.component_name | string | 组件名称 |
| data.sonarqube_project_key | string | SonarQube项目键 |
| data.status | string | 扫描状态（pending/checking/passed/failed） |
| data.created_at | string | 创建时间 |
| data.updated_at | string | 更新时间 |

### 响应示例

```json
{
  "code": 200,
  "message": "Scan enabled successfully",
  "data": {
    "id": 1,
    "component_id": "my-component",
    "component_name": "My Application",
    "sonarqube_project_key": "my-component",
    "status": "pending",
    "created_at": "2025-12-31T10:00:00Z",
    "updated_at": "2025-12-31T10:00:00Z"
  }
}
```

### 错误响应

**400 Bad Request** - 请求参数错误
```json
{
  "code": 400,
  "message": "Invalid request: component_id is required"
}
```

**500 Internal Server Error** - 组件已开启扫描
```json
{
  "code": 500,
  "message": "component my-component already has scan enabled"
}
```

---

## 2. 获取扫描状态

### 接口说明
获取指定组件的代码扫描状态和质量门条件。

### 请求信息
- **URL**: `/components/:component_id/status`
- **Method**: `GET`

### 路径参数

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| component_id | string | 是 | 组件ID |

### 请求示例

```
GET /api/v1/components/my-component/status
```

### 响应参数

| 参数名 | 类型 | 说明 |
|--------|------|------|
| code | int | 响应状态码 |
| message | string | 响应消息 |
| data | object | 状态信息 |
| data.enabled | bool | 是否已开启扫描 |
| data.component_id | string | 组件ID |
| data.component_name | string | 组件名称 |
| data.status | string | 扫描状态 |
| data.status_desc | string | 状态描述 |
| data.quality_conditions | array | 质量门条件列表 |
| data.updated_at | string | 更新时间 |

#### quality_conditions 字段说明

| 参数名 | 类型 | 说明 |
|--------|------|------|
| quality_metric | string | 质量指标名称 |
| condition_type | string | 条件类型（新代码条件/总体代码条件） |
| condition | string | 条件描述 |
| actual_value | string | 实际值 |
| status | string | 条件状态（通过/未通过/警告） |
| metric_key | string | 指标键名 |
| comparator | string | 比较器（LT/GT/EQ/NE） |
| error_threshold | string | 错误阈值 |

### 响应示例

**检测未开启**
```json
{
  "code": 200,
  "message": "检测未开启",
  "data": {
    "component_id": "my-component",
    "enabled": false
  }
}
```

**检测已开启 - 待检测**
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "enabled": true,
    "component_id": "my-component",
    "component_name": "My Application",
    "status": "pending",
    "status_desc": "待检测",
    "quality_conditions": [],
    "updated_at": "2025-12-31 10:00:00"
  }
}
```

**检测已开启 - 检测失败**
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "enabled": true,
    "component_id": "my-component",
    "component_name": "My Application",
    "status": "failed",
    "status_desc": "检测不通过",
    "quality_conditions": [
      {
        "quality_metric": "单元测试覆盖率",
        "condition_type": "总体代码条件",
        "condition": "低于 80%",
        "actual_value": "0.0%",
        "status": "未通过",
        "metric_key": "coverage",
        "comparator": "LT",
        "error_threshold": "80"
      },
      {
        "quality_metric": "代码重复率",
        "condition_type": "总体代码条件",
        "condition": "高于 5%",
        "actual_value": "5.5%",
        "status": "未通过",
        "metric_key": "duplicated_lines_density",
        "comparator": "GT",
        "error_threshold": "5"
      }
    ],
    "updated_at": "2025-12-31 10:30:00"
  }
}
```

---

## 3. 获取检测报告

### 接口说明
获取指定组件的详细代码质量报告，包括质量概览和问题详情。

### 请求信息
- **URL**: `/components/:component_id/report`
- **Method**: `GET`

### 路径参数

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| component_id | string | 是 | 组件ID |

### 查询参数

| 参数名 | 类型 | 必填 | 默认值 | 说明 |
|--------|------|------|--------|------|
| page | int | 否 | 1 | 页码 |
| page_size | int | 否 | 20 | 每页数量 |

### 请求示例

```
GET /api/v1/components/my-component/report?page=1&page_size=20
```

### 响应参数

| 参数名 | 类型 | 说明 |
|--------|------|------|
| code | int | 响应状态码 |
| message | string | 响应消息 |
| data | object | 报告数据 |
| data.quality_overview | object | 质量概览 |
| data.issue_details | object | 问题详情 |
| data.last_scan_time | string | 上次检测时间 |

#### quality_overview 字段说明

| 参数名 | 类型 | 说明 |
|--------|------|------|
| bugs | object | Bug统计 |
| bugs.value | string | Bug数量 |
| bugs.rating | string | 可靠性等级（A-E） |
| vulnerabilities | object | 漏洞统计 |
| vulnerabilities.value | string | 漏洞数量 |
| vulnerabilities.rating | string | 安全性等级（A-E） |
| code_smells | object | 代码异味统计 |
| code_smells.value | string | 代码异味数量 |
| code_smells.rating | string | 可维护性等级（A-E） |
| duplication_rate | object | 重复率统计 |
| duplication_rate.value | string | 重复率（百分比） |
| duplication_rate.rating | string | 重复率等级（A-E） |

#### issue_details 字段说明

| 参数名 | 类型 | 说明 |
|--------|------|------|
| total | int | 问题总数 |
| total_effort | string | 总修复工作量 |
| page | int | 当前页码 |
| page_size | int | 每页数量 |
| issues | array | 问题列表 |

#### issues 数组元素说明

| 参数名 | 类型 | 说明 |
|--------|------|------|
| id | string | 问题ID |
| file | string | 文件路径 |
| description | string | 问题描述 |
| type | string | 问题类型（Bug/Code Smell/Vulnerability/Security Hotspot） |
| severity | string | 严重程度（Blocker/Critical/Major/Minor/Info） |
| status | string | 问题状态（Open/Confirmed/Reopened/Resolved/Closed） |
| effort | string | 修复工作量 |
| time | string | 创建时间 |
| line | string | 代码行号 |

### 响应示例

**检测未开启**
```json
{
  "code": 200,
  "message": "检测未开启",
  "data": {
    "component_id": "my-component",
    "enabled": false
  }
}
```

**检测报告**
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "quality_overview": {
      "bugs": {
        "value": "69",
        "rating": "A"
      },
      "vulnerabilities": {
        "value": "0",
        "rating": "A"
      },
      "code_smells": {
        "value": "546",
        "rating": "A"
      },
      "duplication_rate": {
        "value": "5.5%",
        "rating": "C"
      }
    },
    "issue_details": {
      "total": 615,
      "total_effort": "17h",
      "page": 1,
      "page_size": 20,
      "issues": [
        {
          "id": "AZtyLrmEe2DAxyCY4CE1",
          "file": "public/static/css/custom.css",
          "description": "Unexpected empty source",
          "type": "Code Smell",
          "severity": "Major",
          "status": "Open",
          "effort": "1min",
          "time": "2025-12-31",
          "line": "L1"
        }
      ]
    },
    "last_scan_time": "2025-12-31 11:33:54"
  }
}
```

---

## 4. 获取扫描结果

### 接口说明
获取指定组件的基本扫描结果信息。

### 请求信息
- **URL**: `/components/:component_id`
- **Method**: `GET`

### 路径参数

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| component_id | string | 是 | 组件ID |

### 请求示例

```
GET /api/v1/components/my-component
```

### 响应参数

| 参数名 | 类型 | 说明 |
|--------|------|------|
| code | int | 响应状态码 |
| message | string | 响应消息 |
| data | object | 结果数据 |
| data.enabled | bool | 是否已开启扫描 |
| data.id | int | 数据库记录ID |
| data.component_id | string | 组件ID |
| data.component_name | string | 组件名称 |
| data.sonarqube_project_key | string | SonarQube项目键 |
| data.status | string | 扫描状态 |
| data.created_at | string | 创建时间 |
| data.updated_at | string | 更新时间 |

### 响应示例

**检测未开启**
```json
{
  "code": 200,
  "message": "检测未开启",
  "data": {
    "component_id": "my-component",
    "enabled": false
  }
}
```

**检测已开启**
```json
{
  "code": 200,
  "message": "Success",
  "data": {
    "enabled": true,
    "id": 1,
    "component_id": "my-component",
    "component_name": "My Application",
    "sonarqube_project_key": "my-component",
    "status": "passed",
    "created_at": "2025-12-31T10:00:00Z",
    "updated_at": "2025-12-31T11:30:00Z"
  }
}
```

---

## 5. 关闭代码扫描

### 接口说明
关闭指定组件的代码质量扫描。

### 请求信息
- **URL**: `/components/:component_id`
- **Method**: `DELETE`

### 路径参数

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| component_id | string | 是 | 组件ID |

### 请求示例

```
DELETE /api/v1/components/my-component
```

### 响应参数

| 参数名 | 类型 | 说明 |
|--------|------|------|
| code | int | 响应状态码 |
| message | string | 响应消息 |

### 响应示例

**成功**
```json
{
  "code": 200,
  "message": "Scan disabled successfully"
}
```

**错误**
```json
{
  "code": 500,
  "message": "component my-component not found"
}
```

---

## 状态码说明

| 状态码 | 说明 |
|--------|------|
| 200 | 请求成功 |
| 400 | 请求参数错误 |
| 500 | 服务器内部错误 |

## 扫描状态说明

| 状态值 | 说明 |
|--------|------|
| pending | 待检测 |
| checking | 检测中 |
| passed | 检测通过 |
| failed | 检测不通过 |

## 质量等级说明

| 等级 | 说明 |
|------|------|
| A | 优秀 |
| B | 良好 |
| C | 中等 |
| D | 较差 |
| E | 很差 |

## 问题严重程度说明

| 严重程度 | 说明 |
|----------|------|
| Blocker | 阻断级别 - 必须立即修复 |
| Critical | 严重级别 - 需要尽快修复 |
| Major | 主要级别 - 应该修复 |
| Minor | 次要级别 - 建议修复 |
| Info | 提示级别 - 可选修复 |
