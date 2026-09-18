package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"github.com/rainbond/rainbond-gpu/internal/service"
	"github.com/rainbond/rainbond-gpu/pkg/gpu"
	"github.com/rainbond/rainbond-gpu/pkg/prometheus"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestComponentGPUValidationErrorsReturnBadRequest(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open("file:component-gpu-handler?mode=memory&cache=shared"), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	if err := db.AutoMigrate(&models.ComponentGPUConfig{}); err != nil {
		t.Fatalf("migrate test database: %v", err)
	}
	cache := service.NewComponentGPUConfigCache()
	cache.ReplaceAll(nil)
	testService := service.NewComponentGPUServiceWithDB(db, cache)
	previousService := componentGPUService
	componentGPUService = testService
	t.Cleanup(func() {
		componentGPUService = previousService
		sqlDB, dbErr := db.DB()
		if dbErr == nil {
			_ = sqlDB.Close()
		}
	})

	routes := gin.New()
	routes.POST("/api/v1/components/gpu", CreateComponentGPUConfig)
	routes.PUT("/api/v1/components/gpu/:service_id", UpdateComponentGPUConfig)

	createResponse := httptest.NewRecorder()
	createRequest := httptest.NewRequest(http.MethodPost, "/api/v1/components/gpu", strings.NewReader(
		`{"service_id":"invalid-create","gpu_count":1}`,
	))
	createRequest.Header.Set("Content-Type", "application/json")
	routes.ServeHTTP(createResponse, createRequest)
	if createResponse.Code != http.StatusBadRequest {
		t.Fatalf("invalid create status = %d, want %d; body=%s", createResponse.Code, http.StatusBadRequest, createResponse.Body.String())
	}

	if _, err := testService.CreateConfig(&models.ComponentGPUConfigCreateRequest{
		ServiceID: "service-a",
		GPUCount:  1,
		GPUType:   "nvidia.com/gpu",
	}); err != nil {
		t.Fatalf("seed valid config: %v", err)
	}
	updateResponse := httptest.NewRecorder()
	updateRequest := httptest.NewRequest(http.MethodPut, "/api/v1/components/gpu/service-a", strings.NewReader(
		`{"gpu_type":"cpu"}`,
	))
	updateRequest.Header.Set("Content-Type", "application/json")
	routes.ServeHTTP(updateResponse, updateRequest)
	if updateResponse.Code != http.StatusBadRequest {
		t.Fatalf("invalid update status = %d, want %d; body=%s", updateResponse.Code, http.StatusBadRequest, updateResponse.Body.String())
	}
}

func TestGetComponentGPUConfigIncludesCurrentMemoryUsage(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db, err := gorm.Open(sqlite.Open("file:component-gpu-usage-handler?mode=memory&cache=shared"), &gorm.Config{
		Logger: logger.Default.LogMode(logger.Silent),
	})
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	if err := db.AutoMigrate(&models.ComponentGPUConfig{}); err != nil {
		t.Fatalf("migrate test database: %v", err)
	}
	cache := service.NewComponentGPUConfigCache()
	cache.ReplaceAll(nil)
	testService := service.NewComponentGPUServiceWithDB(db, cache)
	if _, err := testService.CreateConfig(&models.ComponentGPUConfigCreateRequest{
		ServiceID: "service-a",
		GPUCount:  1,
		GPUMemory: 1024,
		GPUType:   "nvidia.com/gpu",
	}); err != nil {
		t.Fatalf("seed component GPU config: %v", err)
	}

	metricsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if query := r.URL.Query().Get("query"); query != "hami_vgpu_memory_used_bytes" {
			t.Fatalf("unexpected Prometheus query %q", query)
		}
		fmt.Fprint(w, `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"container":"main","device_uuid":"GPU-1","namespace":"default","node":"gpu-node","pod":"service-a-pod","vdevice_index":"0"},"value":[1,"134217728"]}]}}`)
	}))
	t.Cleanup(metricsServer.Close)
	testCollector := gpu.NewCollector(
		fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: metav1.ObjectMeta{
			Name: "service-a-pod", Namespace: "default", Labels: map[string]string{"service_id": "service-a"},
		}}),
		prometheus.NewClient(metricsServer.URL),
	)

	previousService := componentGPUService
	previousCollector := gpuCollector
	componentGPUService = testService
	gpuCollector = testCollector
	t.Cleanup(func() {
		componentGPUService = previousService
		gpuCollector = previousCollector
		sqlDB, dbErr := db.DB()
		if dbErr == nil {
			_ = sqlDB.Close()
		}
	})

	routes := gin.New()
	routes.GET("/api/v1/components/gpu/:service_id", GetComponentGPUConfig)
	response := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/v1/components/gpu/service-a", nil)
	routes.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body=%s", response.Code, http.StatusOK, response.Body.String())
	}

	var body struct {
		ServiceID     string `json:"service_id"`
		GPUMemoryUsed int64  `json:"gpu_memory_used"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if body.ServiceID != "service-a" || body.GPUMemoryUsed != 128 {
		t.Fatalf("unexpected response: %#v", body)
	}
}
