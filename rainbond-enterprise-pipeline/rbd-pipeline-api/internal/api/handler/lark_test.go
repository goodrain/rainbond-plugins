package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/goodrain/rbd-pipeline/api/internal/service"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/labstack/echo/v4"
)

// setupTestHandler 设置测试 handler
func setupTestHandler(baseURL string) *Handler {
	config := &utils.Config{}
	config.Lark.AppID = "test_app_id"
	config.Lark.AppSecret = "test_secret"
	config.Lark.APIBaseURL = baseURL

	larkService := service.NewLarkService(config)

	return &Handler{
		LarkService: larkService,
	}
}

// TestGetDepartmentEmployees_Handler 测试 HTTP Handler
func TestGetDepartmentEmployees_Handler(t *testing.T) {
	tests := []struct {
		name               string
		requestBody        interface{}
		setupMockServer    bool
		mockServerResponse service.EmployeeFilterResponse
		expectedStatus     int
		validateResponse   func(*testing.T, map[string]interface{})
	}{
		{
			name: "成功请求",
			requestBody: map[string]interface{}{
				"department_id": "od-test-dept-001",
				"page_size":     10,
				"only_active":   true,
			},
			setupMockServer: true,
			mockServerResponse: service.EmployeeFilterResponse{
				Code: 0,
				Msg:  "ok",
				Data: struct {
					Employees    []service.Employee   `json:"employees"`
					PageResponse service.PageResponse `json:"page_response"`
				}{
					Employees: []service.Employee{
						{
							BaseInfo: service.BaseInfo{
								EmployeeID: "E001",
								Name: service.NameField{
									Name: service.NameValue{
										DefaultValue: "测试员工",
									},
								},
								Email: "test@example.com",
							},
						},
					},
					PageResponse: service.PageResponse{
						HasMore:   false,
						PageToken: "",
					},
				},
			},
			expectedStatus: http.StatusOK,
			validateResponse: func(t *testing.T, resp map[string]interface{}) {
				if resp["code"].(float64) != 0 {
					t.Errorf("Expected code 0, got %v", resp["code"])
				}
				data := resp["data"].(map[string]interface{})
				employees := data["employees"].([]interface{})
				if len(employees) != 1 {
					t.Errorf("Expected 1 employee, got %d", len(employees))
				}
			},
		},
		{
			name: "缺少 department_id",
			requestBody: map[string]interface{}{
				"page_size": 10,
			},
			expectedStatus: http.StatusBadRequest,
			validateResponse: func(t *testing.T, resp map[string]interface{}) {
				if resp["error"] == nil {
					t.Error("Expected error message")
				}
			},
		},
		{
			name:           "无效的请求体",
			requestBody:    "invalid json",
			expectedStatus: http.StatusBadRequest,
			validateResponse: func(t *testing.T, resp map[string]interface{}) {
				if resp["error"] == nil {
					t.Error("Expected error message")
				}
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// 创建 Echo 实例
			e := echo.New()

			// 准备请求体
			var reqBody []byte
			var err error
			if str, ok := tt.requestBody.(string); ok {
				reqBody = []byte(str)
			} else {
				reqBody, err = json.Marshal(tt.requestBody)
				if err != nil {
					t.Fatal(err)
				}
			}

			// 创建请求
			req := httptest.NewRequest(http.MethodPost, "/api/v1/lark/departments/employees", bytes.NewBuffer(reqBody))
			req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
			rec := httptest.NewRecorder()
			c := e.NewContext(req, rec)

			// 设置 handler
			handler := setupTestHandler("http://localhost:9999")
			if tt.setupMockServer {
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					w.Header().Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
					if strings.HasPrefix(r.URL.Path, "/open-apis/auth/") {
						json.NewEncoder(w).Encode(service.TenantAccessTokenResponse{Code: 0, Expire: 7200})
						return
					}
					json.NewEncoder(w).Encode(tt.mockServerResponse)
				}))
				t.Cleanup(server.Close)
				handler = setupTestHandler(server.URL)
			}
			previous := GlobalHandler
			GlobalHandler = handler
			t.Cleanup(func() { GlobalHandler = previous })

			// 执行当前包级 handler。
			err = GetDepartmentEmployees(c)
			if err != nil {
				t.Fatal(err)
			}

			// 验证响应状态码
			if rec.Code != tt.expectedStatus {
				t.Errorf("Expected status %d, got %d", tt.expectedStatus, rec.Code)
			}

			// 如果有自定义验证函数，执行验证
			if tt.validateResponse != nil && rec.Code == http.StatusOK {
				var response map[string]interface{}
				if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
					t.Fatalf("Failed to unmarshal response: %v", err)
				}
				tt.validateResponse(t, response)
			}

			// 检查错误响应
			if rec.Code >= 400 && tt.validateResponse != nil {
				var response map[string]interface{}
				if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
					t.Fatalf("Failed to unmarshal error response: %v", err)
				}
				tt.validateResponse(t, response)
			}
		})
	}
}

// TestGetDepartmentEmployees_ServiceNotInitialized 测试服务未初始化的情况
func TestGetDepartmentEmployees_ServiceNotInitialized(t *testing.T) {
	e := echo.New()
	req := httptest.NewRequest(http.MethodPost, "/", bytes.NewBufferString(`{"department_id":"test"}`))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	c := e.NewContext(req, rec)

	// 创建一个没有初始化 LarkService 的 handler
	previous := GlobalHandler
	GlobalHandler = &Handler{}
	t.Cleanup(func() { GlobalHandler = previous })

	if err := GetDepartmentEmployees(c); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("Expected HTTP 500 when LarkService is nil, got %d", rec.Code)
	}
}

// BenchmarkGetDepartmentEmployees 性能基准测试
func BenchmarkGetDepartmentEmployees(b *testing.B) {
	previous := GlobalHandler
	GlobalHandler = setupTestHandler("http://localhost:9999")
	b.Cleanup(func() { GlobalHandler = previous })
	e := echo.New()

	reqBody, _ := json.Marshal(map[string]interface{}{
		"department_id": "od-test-dept-001",
		"page_size":     10,
		"only_active":   true,
	})

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/lark/departments/employees", bytes.NewBuffer(reqBody))
		req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
		rec := httptest.NewRecorder()
		c := e.NewContext(req, rec)

		GetDepartmentEmployees(c)
	}
}
