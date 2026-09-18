# 飞书 API 集成使用指南

## 概述

本文档介绍如何使用 rbd-pipeline-api 中集成的飞书 API 功能，用于获取部门员工信息。

## 配置

### 环境变量配置

在使用飞书 API 之前，需要配置以下环境变量：

```bash
# 飞书应用 ID（必填）
export RBD_PIPELINE_LARK_APP_ID="your_app_id"

# 飞书应用密钥（必填）
export RBD_PIPELINE_LARK_APP_SECRET="your_app_secret"

# 飞书 API 基础 URL（可选，默认为 https://open.feishu.cn）
export RBD_PIPELINE_LARK_API_BASE_URL="https://open.feishu.cn"
```

### 获取应用凭证

1. 登录飞书开放平台：https://open.feishu.cn/
2. 创建自建应用或使用现有应用
3. 在应用详情页面获取 `App ID` 和 `App Secret`
4. 确保应用已开通以下权限：
   - `contact:employee:read` - 读取员工信息
   - `contact:department:read` - 读取部门信息

## API 接口

### 获取部门列表

#### 接口信息

- **路径**: `/api/v1/lark/departments`
- **方法**: `POST`
- **认证**: 无需额外认证（服务端自动管理 tenant_access_token）

#### 请求参数

```json
{
  "parent_department_id": "0",
  "required_fields": [
    "name",
    "department_id",
    "parent_department_id",
    "member_count"
  ],
  "page_size": 100,
  "page_token": ""
}
```

**参数说明**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| parent_department_id | string | 否 | 父部门 ID，"0" 表示根部门，空字符串表示所有部门 |
| required_fields | array | 否 | 需要返回的字段列表，默认返回常用字段 |
| page_size | int | 否 | 分页大小，默认 100，最大 100 |
| page_token | string | 否 | 分页标记，首次请求留空 |

**可用的字段列表**：

部门基本信息：
- `name` - 部门名称（中文）
- `en_name` - 部门名称（英文）
- `department_id` - 部门 ID
- `parent_department_id` - 父部门 ID
- `leader_user_id` - 部门负责人 user_id
- `member_count` - 部门成员数量
- `status` - 部门状态（1: 正常，0: 已删除）
- `order` - 部门排序
- `chat_id` - 部门群 ID
- `leaders` - 部门负责人列表

#### 响应示例

```json
{
  "code": 0,
  "msg": "ok",
  "data": {
    "items": [
      {
        "department_id": "od-dept-001",
        "name": "技术部",
        "en_name": "Technology",
        "parent_department_id": "0",
        "member_count": 50,
        "status": 1,
        "order": 1
      },
      {
        "department_id": "od-dept-002",
        "name": "产品部",
        "en_name": "Product",
        "parent_department_id": "0",
        "member_count": 30,
        "status": 1,
        "order": 2
      }
    ],
    "has_more": false,
    "page_token": "",
    "total_count": 2,
    "page_size": 100
  }
}
```

#### 错误响应

```json
{
  "error": "Failed to filter departments: code=99991663, msg=app_access_token not found"
}
```

### 获取部门员工列表

#### 接口信息

- **路径**: `/api/v1/lark/departments/employees`
- **方法**: `POST`
- **认证**: 无需额外认证（服务端自动管理 tenant_access_token）

#### 请求参数

```json
{
  "department_id": "od-e39100715b9b76374b775d5c8bbe3a0f",
  "required_fields": [
    "base_info.employee_id",
    "base_info.name",
    "base_info.email",
    "base_info.mobile"
  ],
  "page_size": 10,
  "page_token": "",
  "only_active": true
}
```

**参数说明**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| department_id | string | 是 | 部门的 open_department_id |
| required_fields | array | 否 | 需要返回的字段列表，默认返回常用字段 |
| page_size | int | 否 | 分页大小，默认 10，最大 100 |
| page_token | string | 否 | 分页标记，首次请求留空 |
| only_active | bool | 否 | 是否只返回在职员工，默认 false |

**可用的字段列表**：

基本信息（base_info）：
- `base_info.employee_id` - 工号
- `base_info.name` - 姓名
- `base_info.en_name` - 英文名
- `base_info.gender` - 性别（1: 男，2: 女）
- `base_info.email` - 邮箱
- `base_info.mobile` - 手机号
- `base_info.departments` - 所属部门列表

工作信息（work_info）：
- `work_info.staff_status` - 在职状态（1: 在职，其他: 离职）
- `work_info.job_title` - 职位

#### 响应示例

```json
{
  "code": 0,
  "msg": "ok",
  "data": {
    "items": [
      {
        "base_info": {
          "employee_id": "E001",
          "name": "张三",
          "en_name": "Zhang San",
          "gender": 1,
          "email": "zhangsan@example.com",
          "mobile": "13800138000",
          "departments": [
            {
              "department_id": "od-e39100715b9b76374b775d5c8bbe3a0f",
              "department_name": "技术部"
            }
          ]
        },
        "work_info": {
          "staff_status": 1,
          "job_title": "软件工程师"
        }
      }
    ],
    "has_more": false,
    "page_token": "",
    "total_count": 1,
    "page_size": 10
  }
}
```

#### 错误响应

```json
{
  "error": "Failed to get department employees: code=99991663, msg=app_access_token not found"
}
```

## 使用示例

### cURL 示例

#### 获取根部门列表

```bash
curl -X POST http://localhost:8080/api/v1/lark/departments \
  -H "Content-Type: application/json" \
  -d '{
    "parent_department_id": "0",
    "page_size": 100
  }'
```

#### 获取子部门列表

```bash
curl -X POST http://localhost:8080/api/v1/lark/departments \
  -H "Content-Type: application/json" \
  -d '{
    "parent_department_id": "od-dept-001",
    "required_fields": ["name", "department_id", "member_count"],
    "page_size": 50
  }'
```

#### 获取指定部门的所有在职员工

```bash
curl -X POST http://localhost:8080/api/v1/lark/departments/employees \
  -H "Content-Type: application/json" \
  -d '{
    "department_id": "od-e39100715b9b76374b775d5c8bbe3a0f",
    "only_active": true,
    "page_size": 20
  }'
```

### Go 代码示例

#### 获取部门列表

```go
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
)

type GetDepartmentsRequest struct {
	ParentDepartmentID string   `json:"parent_department_id"`
	RequiredFields     []string `json:"required_fields,omitempty"`
	PageSize           int      `json:"page_size,omitempty"`
}

func main() {
	// 构建请求 - 获取根部门
	req := GetDepartmentsRequest{
		ParentDepartmentID: "0",
		RequiredFields: []string{
			"name",
			"department_id",
			"member_count",
		},
		PageSize: 100,
	}

	reqData, _ := json.Marshal(req)

	// 发送请求
	resp, err := http.Post(
		"http://localhost:8080/api/v1/lark/departments",
		"application/json",
		bytes.NewBuffer(reqData),
	)
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()

	// 读取响应
	body, _ := io.ReadAll(resp.Body)
	fmt.Println(string(body))
}
```

#### 获取部门员工

```go
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
)

type DepartmentEmployeesRequest struct {
	DepartmentID   string   `json:"department_id"`
	RequiredFields []string `json:"required_fields,omitempty"`
	PageSize       int      `json:"page_size,omitempty"`
	OnlyActive     bool     `json:"only_active,omitempty"`
}

func main() {
	// 构建请求
	req := DepartmentEmployeesRequest{
		DepartmentID: "od-e39100715b9b76374b775d5c8bbe3a0f",
		RequiredFields: []string{
			"base_info.employee_id",
			"base_info.name",
			"base_info.email",
		},
		PageSize:   10,
		OnlyActive: true,
	}

	reqData, _ := json.Marshal(req)

	// 发送请求
	resp, err := http.Post(
		"http://localhost:8080/api/v1/lark/departments/employees",
		"application/json",
		bytes.NewBuffer(reqData),
	)
	if err != nil {
		panic(err)
	}
	defer resp.Body.Close()

	// 读取响应
	body, _ := io.ReadAll(resp.Body)
	fmt.Println(string(body))
}
```

### JavaScript 示例

#### 获取部门列表

```javascript
// 使用 fetch API 获取根部门
async function getDepartments(parentDepartmentId = '0') {
  const response = await fetch('http://localhost:8080/api/v1/lark/departments', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      parent_department_id: parentDepartmentId,
      required_fields: [
        'name',
        'department_id',
        'parent_department_id',
        'member_count',
      ],
      page_size: 100,
    }),
  });

  const data = await response.json();
  return data;
}

// 使用示例
getDepartments('0')
  .then(data => {
    console.log('部门列表:', data);
    // 遍历部门
    data.data.items.forEach(dept => {
      console.log(`部门: ${dept.name}, 成员数: ${dept.member_count}`);
    });
  })
  .catch(error => console.error('Error:', error));
```

#### 获取部门员工

```javascript
// 使用 fetch API 获取部门员工
async function getDepartmentEmployees(departmentId) {
  const response = await fetch('http://localhost:8080/api/v1/lark/departments/employees', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      department_id: departmentId,
      required_fields: [
        'base_info.employee_id',
        'base_info.name',
        'base_info.email',
      ],
      page_size: 10,
      only_active: true,
    }),
  });

  const data = await response.json();
  return data;
}

// 使用示例
getDepartmentEmployees('od-e39100715b9b76374b775d5c8bbe3a0f')
  .then(data => console.log(data))
  .catch(error => console.error('Error:', error));
```

#### 组合使用 - 获取部门树及员工

```javascript
// 递归获取部门树
async function getDepartmentTree(parentId = '0', depth = 0) {
  const deptsResponse = await getDepartments(parentId);

  if (deptsResponse.code !== 0) {
    throw new Error(deptsResponse.msg);
  }

  const departments = [];

  for (const dept of deptsResponse.data.items) {
    // 获取部门员工
    const employeesResponse = await getDepartmentEmployees(dept.department_id);

    const deptInfo = {
      id: dept.department_id,
      name: dept.name,
      memberCount: dept.member_count,
      employees: employeesResponse.code === 0 ? employeesResponse.data.items : [],
      children: [],
      depth: depth,
    };

    // 递归获取子部门（限制深度避免无限递归）
    if (depth < 3) {
      deptInfo.children = await getDepartmentTree(dept.department_id, depth + 1);
    }

    departments.push(deptInfo);
  }

  return departments;
}

// 使用示例
getDepartmentTree()
  .then(tree => {
    console.log('完整的部门树:', JSON.stringify(tree, null, 2));
  })
  .catch(error => console.error('Error:', error));
```

## 功能特性

### Token 自动管理

服务会自动管理 `tenant_access_token`：
- 自动获取和刷新 token
- Token 在过期前 30 分钟自动刷新
- 并发请求时使用同一个 token（避免频繁请求）
- Token 缓存在内存中，无需手动管理

### 分页查询

如果员工数量较多，需要进行分页查询：

```bash
# 第一页
curl -X POST http://localhost:8080/api/v1/lark/departments/employees \
  -H "Content-Type: application/json" \
  -d '{
    "department_id": "od-e39100715b9b76374b775d5c8bbe3a0f",
    "page_size": 10
  }'

# 如果 has_more 为 true，使用返回的 page_token 获取下一页
curl -X POST http://localhost:8080/api/v1/lark/departments/employees \
  -H "Content-Type: application/json" \
  -d '{
    "department_id": "od-e39100715b9b76374b775d5c8bbe3a0f",
    "page_size": 10,
    "page_token": "next_page_token_from_previous_response"
  }'
```

## 故障排查

### 常见错误

1. **配置未设置**
   ```json
   {"error": "Lark service is not configured"}
   ```
   解决方法：检查环境变量 `RBD_PIPELINE_LARK_APP_ID` 和 `RBD_PIPELINE_LARK_APP_SECRET` 是否已设置

2. **Token 获取失败**
   ```json
   {"error": "Failed to get tenant access token: code=10014, msg=invalid app_id or app_secret"}
   ```
   解决方法：验证 App ID 和 App Secret 是否正确

3. **权限不足**
   ```json
   {"error": "Failed to filter employees: code=99991401, msg=app has no permission"}
   ```
   解决方法：在飞书开放平台为应用添加所需权限

4. **部门 ID 无效**
   ```json
   {"error": "department_id is required"}
   ```
   解决方法：确保请求中包含有效的 department_id

## 注意事项

1. 确保飞书应用已发布并获得必要的权限
2. department_id 使用的是 `open_department_id`，不是部门名称
3. Token 会在内存中缓存，如果服务重启，会自动重新获取
4. 建议设置合适的 page_size 以优化性能（推荐 10-50）
5. 生产环境建议使用 HTTPS 保护 API 通信
