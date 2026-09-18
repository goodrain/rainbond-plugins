package router

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestRouterRejectsOversizedRequestBodies(t *testing.T) {
	gin.SetMode(gin.TestMode)
	routes := SetupRouter(func() bool { return true })
	response := httptest.NewRecorder()
	body := bytes.NewReader(make([]byte, maxAPIRequestBodyBytes+1))
	request := httptest.NewRequest(http.MethodPost, "/api/v1/components/gpu", body)
	request.Header.Set("Content-Type", "application/json")
	routes.ServeHTTP(response, request)

	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("expected oversized request status 413, got %d", response.Code)
	}
}

func TestHealthRouteRemainsAvailable(t *testing.T) {
	gin.SetMode(gin.TestMode)
	routes := SetupRouter(func() bool { return false })
	response := httptest.NewRecorder()
	routes.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/health", nil))

	if response.Code != http.StatusOK {
		t.Fatalf("expected /health status 200, got %d", response.Code)
	}
}

func TestReadyRouteReflectsInjectedReadiness(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ready := false
	routes := SetupRouter(func() bool { return ready })

	response := httptest.NewRecorder()
	routes.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ready", nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected /ready status 503 while unavailable, got %d", response.Code)
	}

	ready = true
	response = httptest.NewRecorder()
	routes.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ready", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("expected /ready status 200 when ready, got %d", response.Code)
	}
}

func TestReadyRouteTreatsMissingReadinessAsUnavailable(t *testing.T) {
	gin.SetMode(gin.TestMode)
	routes := SetupRouter(nil)
	response := httptest.NewRecorder()
	routes.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/ready", nil))

	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected nil readiness to return 503, got %d", response.Code)
	}
}
