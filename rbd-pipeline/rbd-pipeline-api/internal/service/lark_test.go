package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/goodrain/rbd-pipeline/api/internal/utils"
)

// TestGetTenantAccessToken 测试获取 tenant_access_token
func TestGetTenantAccessToken(t *testing.T) {
	tests := []struct {
		name           string
		appID          string
		appSecret      string
		mockResponse   TenantAccessTokenResponse
		mockStatusCode int
		expectError    bool
		checkCache     bool
	}{
		{
			name:      "成功获取 token",
			appID:     "cli_test_app_id",
			appSecret: "test_app_secret",
			mockResponse: TenantAccessTokenResponse{
				Code:              0,
				Msg:               "ok",
				TenantAccessToken: "t-test-token-12345",
				Expire:            7200,
			},
			mockStatusCode: http.StatusOK,
			expectError:    false,
			checkCache:     true,
		},
		{
			name:      "App ID 或 Secret 错误",
			appID:     "invalid_app_id",
			appSecret: "invalid_secret",
			mockResponse: TenantAccessTokenResponse{
				Code: 10014,
				Msg:  "invalid app_id or app_secret",
			},
			mockStatusCode: http.StatusOK,
			expectError:    true,
			checkCache:     false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// 创建 mock HTTP 服务器
			mockServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				// 验证请求方法
				if r.Method != "POST" {
					t.Errorf("Expected POST request, got %s", r.Method)
				}

				// 验证请求头
				if r.Header.Get("Content-Type") != "application/json; charset=utf-8" {
					t.Errorf("Expected Content-Type application/json; charset=utf-8, got %s", r.Header.Get("Content-Type"))
				}

				// 验证请求体
				var reqBody map[string]string
				if err := json.NewDecoder(r.Body).Decode(&reqBody); err != nil {
					t.Errorf("Failed to decode request body: %v", err)
				}

				if reqBody["app_id"] != tt.appID {
					t.Errorf("Expected app_id %s, got %s", tt.appID, reqBody["app_id"])
				}

				if reqBody["app_secret"] != tt.appSecret {
					t.Errorf("Expected app_secret %s, got %s", tt.appSecret, reqBody["app_secret"])
				}

				// 返回 mock 响应
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tt.mockStatusCode)
				json.NewEncoder(w).Encode(tt.mockResponse)
			}))
			defer mockServer.Close()

			// 创建 LarkService
			config := &utils.Config{}
			config.Lark.AppID = tt.appID
			config.Lark.AppSecret = tt.appSecret
			config.Lark.APIBaseURL = mockServer.URL

			service := NewLarkService(config)

			// 调用方法
			token, err := service.getTenantAccessToken(context.Background())

			// 验证结果
			if tt.expectError {
				if err == nil {
					t.Errorf("Expected error, but got nil")
				}
			} else {
				if err != nil {
					t.Errorf("Unexpected error: %v", err)
				}

				if token != tt.mockResponse.TenantAccessToken {
					t.Errorf("Expected token %s, got %s", tt.mockResponse.TenantAccessToken, token)
				}

				// 验证缓存
				if tt.checkCache {
					if service.tenantToken != tt.mockResponse.TenantAccessToken {
						t.Errorf("Token not cached properly")
					}

					// 验证过期时间设置正确
					expectedExpire := time.Now().Add(time.Duration(tt.mockResponse.Expire-1800) * time.Second)
					if service.tokenExpireTime.Before(expectedExpire.Add(-5*time.Second)) ||
						service.tokenExpireTime.After(expectedExpire.Add(5*time.Second)) {
						t.Errorf("Token expire time not set correctly")
					}
				}
			}
		})
	}
}

// TestGetTenantAccessToken_Cache 测试 token 缓存功能
func TestGetTenantAccessToken_Cache(t *testing.T) {
	requestCount := 0

	// 创建 mock HTTP 服务器
	mockServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		resp := TenantAccessTokenResponse{
			Code:              0,
			Msg:               "ok",
			TenantAccessToken: "t-cached-token",
			Expire:            7200,
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(resp)
	}))
	defer mockServer.Close()

	// 创建 LarkService
	config := &utils.Config{}
	config.Lark.AppID = "test_app_id"
	config.Lark.AppSecret = "test_secret"
	config.Lark.APIBaseURL = mockServer.URL

	service := NewLarkService(config)

	// 第一次调用
	token1, err := service.getTenantAccessToken(context.Background())
	if err != nil {
		t.Fatalf("First call failed: %v", err)
	}

	// 第二次调用（应该使用缓存）
	token2, err := service.getTenantAccessToken(context.Background())
	if err != nil {
		t.Fatalf("Second call failed: %v", err)
	}

	// 验证两次返回相同 token
	if token1 != token2 {
		t.Errorf("Expected cached token, got different tokens: %s vs %s", token1, token2)
	}

	// 验证只发起了一次 HTTP 请求
	if requestCount != 1 {
		t.Errorf("Expected 1 HTTP request, got %d", requestCount)
	}
}

// TestGetDepartmentEmployees 测试获取部门员工
func TestGetDepartmentEmployees(t *testing.T) {
	tests := []struct {
		name              string
		request           *GetDepartmentEmployeesRequest
		mockTokenResponse TenantAccessTokenResponse
		mockEmpResponse   EmployeeFilterResponse
		expectError       bool
		validateRequest   func(*testing.T, *FilterEmployeesRequest)
	}{
		{
			name: "成功获取部门员工",
			request: &GetDepartmentEmployeesRequest{
				DepartmentID: "od-test-dept-001",
				RequiredFields: []string{
					"base_info.employee_id",
					"base_info.name",
				},
				PageSize:   10,
				OnlyActive: true,
			},
			mockTokenResponse: TenantAccessTokenResponse{
				Code:              0,
				Msg:               "ok",
				TenantAccessToken: "t-test-token",
				Expire:            7200,
			},
			mockEmpResponse: EmployeeFilterResponse{
				Code: 0,
				Msg:  "ok",
			Data: struct {
				Employees    []Employee   `json:"employees"`
				PageResponse PageResponse `json:"page_response"`
			}{
				Employees: []Employee{
						{
							BaseInfo: BaseInfo{
								EmployeeID: "E001",
								Name: NameField{
									Name: NameValue{
										DefaultValue: "张三",
									},
								},
								Email: "zhangsan@example.com",
							},
							WorkInfo: WorkInfo{
								StaffStatus: 1,
								JobTitle:    "工程师",
							},
						},
						{
							BaseInfo: BaseInfo{
								EmployeeID: "E002",
								Name: NameField{Name: NameValue{DefaultValue: "李四"}},
								Email:      "lisi@example.com",
							},
							WorkInfo: WorkInfo{
								StaffStatus: 1,
								JobTitle:    "设计师",
							},
						},
					},
					HasMore:    false,
				PageResponse: PageResponse{
					HasMore:   false,
					PageToken: "",
				},
				},
			},
			expectError: false,
			validateRequest: func(t *testing.T, req *FilterEmployeesRequest) {
				// 验证过滤条件
				if len(req.Filter.Conditions) != 2 {
					t.Errorf("Expected 2 conditions, got %d", len(req.Filter.Conditions))
				}

				// 验证部门 ID 条件
				found := false
				for _, cond := range req.Filter.Conditions {
					if cond.Field == "base_info.departments.department_id" {
						found = true
						if cond.Operator != "in" {
							t.Errorf("Expected operator 'in', got %s", cond.Operator)
						}
					}
				}
				if !found {
					t.Error("Department ID condition not found")
				}

				// 验证在职状态条件
				found = false
				for _, cond := range req.Filter.Conditions {
					if cond.Field == "work_info.staff_status" {
						found = true
						if cond.Operator != "eq" {
							t.Errorf("Expected operator 'eq', got %s", cond.Operator)
						}
						if cond.Value != "1" {
							t.Errorf("Expected value '1', got %v", cond.Value)
						}
					}
				}
				if !found {
					t.Error("Staff status condition not found")
				}
			},
		},
		{
			name: "使用默认字段",
			request: &GetDepartmentEmployeesRequest{
				DepartmentID: "od-test-dept-002",
			},
			mockTokenResponse: TenantAccessTokenResponse{
				Code:              0,
				Msg:               "ok",
				TenantAccessToken: "t-test-token",
				Expire:            7200,
			},
			mockEmpResponse: EmployeeFilterResponse{
				Code: 0,
				Msg:  "ok",
			Data: struct {
				Employees    []Employee   `json:"employees"`
				PageResponse PageResponse `json:"page_response"`
			}{
				Employees: []Employee{
				PageResponse: PageResponse{
					HasMore:   false,
					PageToken: "",
				},
				},
			},
			expectError: false,
			validateRequest: func(t *testing.T, req *FilterEmployeesRequest) {
				// 验证使用了默认字段
				expectedFields := []string{
					"base_info.employee_id",
					"base_info.name",
					"base_info.en_name",
					"base_info.gender",
					"base_info.email",
					"base_info.mobile",
					"base_info.departments",
					"work_info.staff_status",
					"work_info.job_title",
				}
				if len(req.RequiredFields) != len(expectedFields) {
					t.Errorf("Expected %d default fields, got %d", len(expectedFields), len(req.RequiredFields))
				}
			},
		},
		{
			name: "分页查询",
			request: &GetDepartmentEmployeesRequest{
				DepartmentID: "od-test-dept-003",
				PageSize:     5,
				PageToken:    "page_token_123",
			},
			mockTokenResponse: TenantAccessTokenResponse{
				Code:              0,
				Msg:               "ok",
				TenantAccessToken: "t-test-token",
				Expire:            7200,
			},
			mockEmpResponse: EmployeeFilterResponse{
				Code: 0,
				Msg:  "ok",
			Data: struct {
				Employees    []Employee   `json:"employees"`
				PageResponse PageResponse `json:"page_response"`
			}{
				Employees: []Employee{
					HasMore:       true,
					NextPageToken: "page_token_456",
					PageSize:      5,
				},
			},
			expectError: false,
			validateRequest: func(t *testing.T, req *FilterEmployeesRequest) {
				if req.PageRequest.PageSize != 5 {
					t.Errorf("Expected page size 5, got %d", req.PageRequest.PageSize)
				}
				if req.PageRequest.PageToken != "page_token_123" {
					t.Errorf("Expected page token 'page_token_123', got %s", req.PageRequest.PageToken)
				}
			},
		},
		{
			name: "API 返回错误",
			request: &GetDepartmentEmployeesRequest{
				DepartmentID: "invalid-dept-id",
			},
			mockTokenResponse: TenantAccessTokenResponse{
				Code:              0,
				Msg:               "ok",
				TenantAccessToken: "t-test-token",
				Expire:            7200,
			},
			mockEmpResponse: EmployeeFilterResponse{
				Code: 99991401,
				Msg:  "app has no permission",
			},
			expectError: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var capturedRequest *FilterEmployeesRequest

			// 创建 mock HTTP 服务器
			mockServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")

				// Token 请求
				if r.URL.Path == "/open-apis/auth/v3/tenant_access_token/internal" {
					json.NewEncoder(w).Encode(tt.mockTokenResponse)
					return
				}

				// 员工过滤请求
				if r.URL.Path == "/open-apis/directory/v1/employees/filter" {
					// 验证 Authorization header
					authHeader := r.Header.Get("Authorization")
					expectedAuth := "Bearer " + tt.mockTokenResponse.TenantAccessToken
					if authHeader != expectedAuth {
						t.Errorf("Expected Authorization %s, got %s", expectedAuth, authHeader)
					}

					// 捕获请求体用于验证
					if err := json.NewDecoder(r.Body).Decode(&capturedRequest); err != nil {
						t.Errorf("Failed to decode request body: %v", err)
					}

					json.NewEncoder(w).Encode(tt.mockEmpResponse)
					return
				}

				w.WriteHeader(http.StatusNotFound)
			}))
			defer mockServer.Close()

			// 创建 LarkService
			config := &utils.Config{}
			config.Lark.AppID = "test_app_id"
			config.Lark.AppSecret = "test_secret"
			config.Lark.APIBaseURL = mockServer.URL

			service := NewLarkService(config)

			// 调用方法
			resp, err := service.GetDepartmentEmployees(context.Background(), tt.request)

			// 验证结果
			if tt.expectError {
				if err == nil {
					t.Errorf("Expected error, but got nil")
				}
			} else {
				if err != nil {
					t.Errorf("Unexpected error: %v", err)
				}

				if resp == nil {
					t.Fatal("Expected response, got nil")
				}

				if resp.Code != tt.mockEmpResponse.Code {
					t.Errorf("Expected code %d, got %d", tt.mockEmpResponse.Code, resp.Code)
				}

				if len(resp.Data.Employees) != len(tt.mockEmpResponse.Data.Employees) {
					t.Errorf("Expected %d employees, got %d",
						len(tt.mockEmpResponse.Data.Employees), len(resp.Data.Employees))
				}

				// 执行自定义验证
				if tt.validateRequest != nil && capturedRequest != nil {
					tt.validateRequest(t, capturedRequest)
				}
			}
		})
	}
}

// TestGetDepartmentEmployees_PageSizeLimits 测试分页大小限制
func TestGetDepartmentEmployees_PageSizeLimits(t *testing.T) {
	tests := []struct {
		name             string
		inputPageSize    int
		expectedPageSize int
	}{
		{
			name:             "默认分页大小",
			inputPageSize:    0,
			expectedPageSize: 10,
		},
		{
			name:             "负数分页大小",
			inputPageSize:    -5,
			expectedPageSize: 10,
		},
		{
			name:             "超过最大值",
			inputPageSize:    200,
			expectedPageSize: 10,
		},
		{
			name:             "正常范围",
			inputPageSize:    50,
			expectedPageSize: 50,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var capturedRequest *FilterEmployeesRequest

			mockServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")

				if r.URL.Path == "/open-apis/auth/v3/tenant_access_token/internal" {
					resp := TenantAccessTokenResponse{
						Code:              0,
						Msg:               "ok",
						TenantAccessToken: "t-test-token",
						Expire:            7200,
					}
					json.NewEncoder(w).Encode(resp)
					return
				}

				if r.URL.Path == "/open-apis/directory/v1/employees/filter" {
					json.NewDecoder(r.Body).Decode(&capturedRequest)
					resp := EmployeeFilterResponse{
						Code: 0,
						Msg:  "ok",
					}
					json.NewEncoder(w).Encode(resp)
					return
				}
			}))
			defer mockServer.Close()

			config := &utils.Config{}
			config.Lark.AppID = "test_app_id"
			config.Lark.AppSecret = "test_secret"
			config.Lark.APIBaseURL = mockServer.URL

			service := NewLarkService(config)

			req := &GetDepartmentEmployeesRequest{
				DepartmentID: "od-test-dept",
				PageSize:     tt.inputPageSize,
			}

			_, err := service.GetDepartmentEmployees(context.Background(), req)
			if err != nil {
				t.Fatalf("Unexpected error: %v", err)
			}

			if capturedRequest.PageRequest.PageSize != tt.expectedPageSize {
				t.Errorf("Expected page size %d, got %d",
					tt.expectedPageSize, capturedRequest.PageRequest.PageSize)
			}
		})
	}
}

// TestGetDepartmentEmployees_ContextCancellation 测试上下文取消
func TestGetDepartmentEmployees_ContextCancellation(t *testing.T) {
	// 创建一个已取消的 context
	ctx, cancel := context.WithCancel(context.Background())
	cancel()

	// 创建一个永不响应的服务器
	mockServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(10 * time.Second)
	}))
	defer mockServer.Close()

	config := &utils.Config{}
	config.Lark.AppID = "test_app_id"
	config.Lark.AppSecret = "test_secret"
	config.Lark.APIBaseURL = mockServer.URL

	service := NewLarkService(config)

	req := &GetDepartmentEmployeesRequest{
		DepartmentID: "od-test-dept",
	}

	// 调用应该因为 context 取消而快速失败
	_, err := service.GetDepartmentEmployees(ctx, req)
	if err == nil {
		t.Error("Expected error due to cancelled context, got nil")
	}
}
