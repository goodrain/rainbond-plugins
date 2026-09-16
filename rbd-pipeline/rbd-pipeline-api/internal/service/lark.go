package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"

	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	lark "github.com/larksuite/oapi-sdk-go/v3"
	larkcore "github.com/larksuite/oapi-sdk-go/v3/core"
	"github.com/sirupsen/logrus"
)

// LarkService 飞书 API 业务逻辑层
// 负责处理飞书 API 调用，包括获取 token 和查询部门员工
type LarkService struct {
	config           *utils.Config
	httpClient       *http.Client
	larkClient       *lark.Client
	tenantToken      string
	tenantTokenMutex sync.RWMutex
	tokenExpireTime  time.Time
}

// NewLarkService 创建飞书服务实例
func NewLarkService(config *utils.Config) *LarkService {
	// 创建飞书 SDK Client
	larkClient := lark.NewClient(config.Lark.AppID, config.Lark.AppSecret)

	return &LarkService{
		config:     config,
		larkClient: larkClient,
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// TenantAccessTokenResponse 租户访问凭证响应
type TenantAccessTokenResponse struct {
	Code              int    `json:"code"`
	Msg               string `json:"msg"`
	TenantAccessToken string `json:"tenant_access_token"`
	Expire            int    `json:"expire"`
}

// getTenantAccessToken 获取 tenant_access_token
// 缓存 token 并在过期前 30 分钟自动刷新
func (s *LarkService) getTenantAccessToken(ctx context.Context) (string, error) {
	s.tenantTokenMutex.RLock()
	// 如果 token 有效且未过期，直接返回
	if s.tenantToken != "" && time.Now().Before(s.tokenExpireTime) {
		token := s.tenantToken
		s.tenantTokenMutex.RUnlock()
		return token, nil
	}
	s.tenantTokenMutex.RUnlock()

	s.tenantTokenMutex.Lock()
	defer s.tenantTokenMutex.Unlock()

	// 再次检查（双重检查锁定）
	if s.tenantToken != "" && time.Now().Before(s.tokenExpireTime) {
		return s.tenantToken, nil
	}

	// 请求新 token
	url := fmt.Sprintf("%s/open-apis/auth/v3/tenant_access_token/internal", s.config.Lark.APIBaseURL)

	reqBody := map[string]string{
		"app_id":     s.config.Lark.AppID,
		"app_secret": s.config.Lark.AppSecret,
	}

	reqData, err := json.Marshal(reqBody)
	if err != nil {
		return "", fmt.Errorf("failed to marshal request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewBuffer(reqData))
	if err != nil {
		return "", fmt.Errorf("failed to create request: %w", err)
	}

	req.Header.Set("Content-Type", "application/json; charset=utf-8")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return "", fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", fmt.Errorf("failed to read response: %w", err)
	}

	var tokenResp TenantAccessTokenResponse
	if err := json.Unmarshal(body, &tokenResp); err != nil {
		return "", fmt.Errorf("failed to unmarshal response: %w", err)
	}

	if tokenResp.Code != 0 {
		return "", fmt.Errorf("failed to get tenant access token: code=%d, msg=%s", tokenResp.Code, tokenResp.Msg)
	}

	// 缓存 token，设置过期时间（提前 30 分钟过期以确保刷新）
	s.tenantToken = tokenResp.TenantAccessToken
	s.tokenExpireTime = time.Now().Add(time.Duration(tokenResp.Expire-1800) * time.Second)

	logrus.Infof("Successfully obtained tenant access token, expires at %s", s.tokenExpireTime.Format(time.RFC3339))

	return s.tenantToken, nil
}

// FilterEmployeesRequest 员工过滤请求
type FilterEmployeesRequest struct {
	Filter         FilterCondition `json:"filter"`
	RequiredFields []string        `json:"required_fields"`
	PageRequest    PageRequest     `json:"page_request"`
}

// FilterCondition 过滤条件
type FilterCondition struct {
	Conditions []Condition `json:"conditions"`
}

// Condition 单个条件
type Condition struct {
	Field    string      `json:"field"`
	Operator string      `json:"operator"`
	Value    interface{} `json:"value"`
}

// PageRequest 分页请求
type PageRequest struct {
	PageSize  int    `json:"page_size"`
	PageToken string `json:"page_token,omitempty"`
}

// EmployeeFilterResponse 员工过滤响应
type EmployeeFilterResponse struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
	Data struct {
		Employees    []Employee   `json:"employees"`
		PageResponse PageResponse `json:"page_response"`
	} `json:"data"`
}

// PageResponse 分页响应
type PageResponse struct {
	HasMore   bool   `json:"has_more"`
	PageToken string `json:"page_token"`
}

// Employee 员工信息
type Employee struct {
	BaseInfo     BaseInfo     `json:"base_info,omitempty"`
	WorkInfo     WorkInfo     `json:"work_info,omitempty"`
	DepartmentID string       `json:"department_id,omitempty"`
	OpenID       string       `json:"open_id,omitempty"`
	UserID       string       `json:"user_id,omitempty"`
	UnionID      string       `json:"union_id,omitempty"`
}

// BaseInfo 基本信息
type BaseInfo struct {
	EmployeeID  string       `json:"employee_id,omitempty"`
	Name        NameField    `json:"name,omitempty"`
	EnName      string       `json:"en_name,omitempty"`
	Gender      int          `json:"gender,omitempty"`
	Avatar      Avatar       `json:"avatar,omitempty"`
	Email       string       `json:"email,omitempty"`
	Mobile      string       `json:"mobile,omitempty"`
	Departments []Department `json:"departments,omitempty"`
}

// NameField 姓名字段（嵌套结构）
type NameField struct {
	Name NameValue `json:"name,omitempty"`
}

// NameValue 姓名值
type NameValue struct {
	DefaultValue string            `json:"default_value,omitempty"`
	I18nValue    map[string]string `json:"i18n_value,omitempty"`
}

// Avatar 头像
type Avatar struct {
	Avatar72     string `json:"avatar_72,omitempty"`
	Avatar240    string `json:"avatar_240,omitempty"`
	Avatar640    string `json:"avatar_640,omitempty"`
	AvatarOrigin string `json:"avatar_origin,omitempty"`
}

// Department 部门
type Department struct {
	DepartmentID   string `json:"department_id,omitempty"`
	DepartmentName string `json:"department_name,omitempty"`
}

// WorkInfo 工作信息
type WorkInfo struct {
	StaffStatus int    `json:"staff_status,omitempty"`
	JobTitle    string `json:"job_title,omitempty"`
}

// GetDepartmentEmployeesRequest 获取部门员工请求参数
type GetDepartmentEmployeesRequest struct {
	DepartmentID   string   `json:"department_id" binding:"required"` // 部门 ID
	RequiredFields []string `json:"required_fields"`                  // 需要返回的字段列表
	PageSize       int      `json:"page_size"`                        // 分页大小
	PageToken      string   `json:"page_token"`                       // 分页 token
	OnlyActive     bool     `json:"only_active"`                      // 只返回在职员工
}

// GetDepartmentEmployees 获取部门下的员工列表
func (s *LarkService) GetDepartmentEmployees(ctx context.Context, req *GetDepartmentEmployeesRequest) (*EmployeeFilterResponse, error) {
	// 设置默认请求字段
	requiredFields := req.RequiredFields
	if len(requiredFields) == 0 {
		requiredFields = []string{
			"base_info.gender",
			"base_info.employee_id",
			"base_info.name",
		}
	}

	// 设置默认分页大小
	pageSize := req.PageSize
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 10
	}

	// 创建请求体 - 完全按照示例代码格式
	bodyJsonStr := fmt.Sprintf(`{
  "filter": {
    "conditions": [              {
                "field": "work_info.staff_status",
                "operator": "eq",
                "value": "1"
            },
            {
                "field": "base_info.departments.department_id",
                "operator": "in",
                "value": "[\"%s\"]"
            }
    ]
  },
  "required_fields": %s,
  "page_request": {
    "page_size": %d
  }
}`, req.DepartmentID, toJSONArray(requiredFields), pageSize)

	body := map[string]interface{}{}
	err := json.Unmarshal([]byte(bodyJsonStr), &body)
	if err != nil {
		logrus.Errorf("Failed to unmarshal body: %v", err)
		return nil, fmt.Errorf("failed to unmarshal body: %w", err)
	}

	// 记录请求体用于调试
	logrus.Debugf("Employee filter request body: %s", bodyJsonStr)

	// 发起请求
	resp, err := s.larkClient.Post(context.Background(),
		"/open-apis/directory/v1/employees/filter?department_id_type=open_department_id&employee_id_type=open_id",
		body,
		larkcore.AccessTokenTypeTenant)

	// 错误处理
	if err != nil {
		logrus.Errorf("Failed to send request: %v", err)
		return nil, fmt.Errorf("failed to send request: %w", err)
	}

	// 获取请求 ID
	logrus.Debugf("Request ID: %s", resp.RequestId())

	// 处理请求结果
	logrus.Debugf("Response status code: %d", resp.StatusCode)
	logrus.Debugf("Response header: %v", resp.Header)
	logrus.Debugf("Response body: %s", string(resp.RawBody))

	// 解析响应
	var employeeResp EmployeeFilterResponse
	if err := json.Unmarshal(resp.RawBody, &employeeResp); err != nil {
		return nil, fmt.Errorf("failed to unmarshal response: %w", err)
	}

	if employeeResp.Code != 0 {
		return nil, fmt.Errorf("failed to filter employees: code=%d, msg=%s", employeeResp.Code, employeeResp.Msg)
	}

	logrus.Infof("Successfully fetched %d employees from department %s", len(employeeResp.Data.Employees), req.DepartmentID)

	return &employeeResp, nil
}

// DepartmentFilterResponse 部门过滤响应
type DepartmentFilterResponse struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
	Data struct {
		Departments  []DepartmentInfo `json:"departments"`
		PageResponse struct {
			HasMore   bool   `json:"has_more"`
			PageToken string `json:"page_token"`
		} `json:"page_response"`
	} `json:"data"`
}

// DepartmentInfo 部门信息
type DepartmentInfo struct {
	DepartmentID    string          `json:"department_id,omitempty"`
	Name            DepartmentName  `json:"name,omitempty"`
	ParentDepartmentID string       `json:"parent_department_id,omitempty"`
	MemberCount     int             `json:"member_count,omitempty"`
	Status          int             `json:"status,omitempty"`
	Order           int             `json:"order,omitempty"`
	Leaders         []Leader        `json:"leaders,omitempty"`
	DepartmentCount map[string]interface{} `json:"department_count,omitempty"`
}

// DepartmentName 部门名称（支持多语言）
type DepartmentName struct {
	DefaultValue string                 `json:"default_value,omitempty"`
	I18nValue    map[string]string      `json:"i18n_value,omitempty"`
}

// Leader 部门负责人
type Leader struct {
	LeaderType int    `json:"leader_type,omitempty"`
	LeaderID   string `json:"leader_id,omitempty"`
}

// GetDepartmentsRequest 获取部门列表请求参数
type GetDepartmentsRequest struct {
	ParentDepartmentID string   `json:"parent_department_id"` // 父部门 ID，"0" 表示根部门
	RequiredFields     []string `json:"required_fields"`      // 需要返回的字段列表
	PageSize           int      `json:"page_size"`            // 分页大小
	PageToken          string   `json:"page_token"`           // 分页 token
}

// GetDepartments 获取部门列表
func (s *LarkService) GetDepartments(ctx context.Context, req *GetDepartmentsRequest) (*DepartmentFilterResponse, error) {
	// 设置默认父部门 ID（如果未指定，默认查询根部门）
	parentDeptID := req.ParentDepartmentID
	if parentDeptID == "" {
		parentDeptID = "0" // 默认查询根部门
	}

	// 设置默认请求字段
	requiredFields := req.RequiredFields
	if len(requiredFields) == 0 {
		requiredFields = []string{
			"name",
			"department_id",
		}
	}

	// 设置默认分页大小
	pageSize := req.PageSize
	if pageSize <= 0 || pageSize > 100 {
		pageSize = 100
	}

	// 构建请求体 JSON 字符串（严格按照官方示例）
	bodyJsonStr := fmt.Sprintf(`{
  "filter": {
    "conditions": [
      {
        "field": "parent_department_id",
        "operator": "eq",
        "value": "\"%s\""
      }
    ]
  },
  "required_fields": %s,
  "page_request": {
    "page_size": %d%s
  }
}`, parentDeptID, toJSONArray(requiredFields), pageSize, func() string {
		if req.PageToken != "" {
			return fmt.Sprintf(",\n    \"page_token\": \"%s\"", req.PageToken)
		}
		return ""
	}())

	// 解析 JSON 字符串为 map
	body := map[string]interface{}{}
	err := json.Unmarshal([]byte(bodyJsonStr), &body)
	if err != nil {
		return nil, fmt.Errorf("failed to unmarshal body: %w", err)
	}

	// 记录请求体用于调试
	logrus.Debugf("Department filter request body: %s", bodyJsonStr)

	// 发起请求
	resp, err := s.larkClient.Post(
		ctx,
		"/open-apis/directory/v1/departments/filter?department_id_type=open_department_id&employee_id_type=open_id",
		body,
		larkcore.AccessTokenTypeTenant,
	)

	// 错误处理
	if err != nil {
		return nil, fmt.Errorf("failed to send request: %w", err)
	}

	// 获取请求 ID
	logrus.Debugf("Request ID: %s", resp.RequestId())

	// 处理请求结果
	logrus.Debugf("Response status code: %d", resp.StatusCode)
	logrus.Debugf("Response body: %s", string(resp.RawBody))

	// 解析响应
	var deptResp DepartmentFilterResponse
	if err := json.Unmarshal(resp.RawBody, &deptResp); err != nil {
		return nil, fmt.Errorf("failed to unmarshal response: %w", err)
	}

	if deptResp.Code != 0 {
		return nil, fmt.Errorf("failed to filter departments: code=%d, msg=%s", deptResp.Code, deptResp.Msg)
	}

	logrus.Infof("Successfully fetched %d departments under parent %s", len(deptResp.Data.Departments), parentDeptID)

	return &deptResp, nil
}

// toJSONArray 将字符串数组转换为 JSON 数组字符串
func toJSONArray(arr []string) string {
	data, _ := json.Marshal(arr)
	return string(data)
}
