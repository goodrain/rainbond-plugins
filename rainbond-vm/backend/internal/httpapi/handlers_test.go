package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/goodrain/rainbond-vm/backend/internal/model"
	"github.com/goodrain/rainbond-vm/backend/internal/service"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func TestInstallStatusHandler(t *testing.T) {
	handler := New(
		stubInstallStatusService{
			status: model.InstallStatusResponse{
				KubeVirtCRDReady: true,
				KubeVirtCRExists: true,
				CDICRDReady:      true,
				CDICRExists:      false,
			},
		},
		&stubKubeVirtConfigService{},
		stubVMMonitorService{},
	)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/install/status", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	var payload responseEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Code != 200 {
		t.Fatalf("expected code 200, got %d", payload.Code)
	}

	var data model.InstallStatusResponse
	if err := json.Unmarshal(payload.Data, &data); err != nil {
		t.Fatalf("decode status response: %v", err)
	}
	if !data.KubeVirtCRDReady || !data.KubeVirtCRExists || !data.CDICRDReady || data.CDICRExists {
		t.Fatalf("unexpected install status %+v", data)
	}
}

func TestHandleVMMonitorQueryRange(t *testing.T) {
	handler := New(
		stubInstallStatusService{},
		&stubKubeVirtConfigService{},
		stubVMMonitorService{
			response: model.VMMonitorQueryRangeResponse{
				MetricKey: "cpu_usage",
				Title:     "CPU使用量",
				Unit:      "cores",
				Series: []model.VMMonitorSeries{
					{
						Name: "demo-vmi",
						Points: [][2]float64{
							{1713582000, 0.12},
						},
					},
				},
			},
		},
	)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/vm/monitor/query_range?service_alias=demo-vm&metric_key=cpu_usage&start=1713582000&end=1713585600&step=60s", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestHandleVMMonitorQueryRangeRejectsMissingMetricKey(t *testing.T) {
	handler := New(stubInstallStatusService{}, &stubKubeVirtConfigService{}, stubVMMonitorService{})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/vm/monitor/query_range?service_alias=demo-vm", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestHandleVMMonitorQueryRangeRejectsUnknownMetricKey(t *testing.T) {
	handler := New(
		stubInstallStatusService{},
		&stubKubeVirtConfigService{},
		stubVMMonitorService{err: service.ErrUnknownMetricKey},
	)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/vm/monitor/query_range?service_alias=demo-vm&metric_key=bad&start=1713582000&end=1713585600&step=60s", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestGetKubeVirtConfigHandler(t *testing.T) {
	handler := New(
		stubInstallStatusService{},
		&stubKubeVirtConfigService{
			response: model.KubeVirtConfigResponse{
				KubeVirtExists: true,
				FeatureGates:   []string{"Snapshot"},
			},
		},
		stubVMMonitorService{},
	)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/kubevirt/config", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestPutKubeVirtConfigHandler(t *testing.T) {
	configSvc := &stubKubeVirtConfigService{
		response: model.KubeVirtConfigResponse{
			KubeVirtExists: true,
			FeatureGates:   []string{"Snapshot"},
		},
	}
	handler := New(stubInstallStatusService{}, configSvc, stubVMMonitorService{})

	body := bytes.NewBufferString(`{"featureGates":["Snapshot","Snapshot"],"pciHostDevices":[],"usb":[]}`)
	req := httptest.NewRequest(http.MethodPut, "/api/v1/kubevirt/config", body)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if len(configSvc.lastRequest.FeatureGates) != 2 {
		t.Fatalf("expected request to reach service, got %+v", configSvc.lastRequest)
	}
}

func TestPutKubeVirtConfigHandlerRejectsInvalidJSON(t *testing.T) {
	handler := New(stubInstallStatusService{}, &stubKubeVirtConfigService{}, stubVMMonitorService{})

	req := httptest.NewRequest(http.MethodPut, "/api/v1/kubevirt/config", bytes.NewBufferString("{"))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestPutKubeVirtConfigHandlerReturnsNotFound(t *testing.T) {
	handler := New(
		stubInstallStatusService{},
		&stubKubeVirtConfigService{
			updateErr: apierrors.NewNotFound(schema.GroupResource{Group: "kubevirt.io", Resource: "kubevirts"}, "kubevirt"),
		},
		stubVMMonitorService{},
	)

	req := httptest.NewRequest(http.MethodPut, "/api/v1/kubevirt/config", bytes.NewBufferString(`{"featureGates":[],"pciHostDevices":[],"usb":[]}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404, got %d", rec.Code)
	}
}

type stubInstallStatusService struct {
	status model.InstallStatusResponse
	err    error
}

func (s stubInstallStatusService) Get(context.Context) (model.InstallStatusResponse, error) {
	return s.status, s.err
}

type stubKubeVirtConfigService struct {
	response    model.KubeVirtConfigResponse
	getErr      error
	updateErr   error
	lastRequest model.UpdateKubeVirtConfigRequest
}

func (s stubKubeVirtConfigService) Get(context.Context) (model.KubeVirtConfigResponse, error) {
	return s.response, s.getErr
}

func (s *stubKubeVirtConfigService) Update(_ context.Context, req model.UpdateKubeVirtConfigRequest) (model.KubeVirtConfigResponse, error) {
	s.lastRequest = req
	if s.updateErr != nil {
		return model.KubeVirtConfigResponse{}, s.updateErr
	}
	return s.response, nil
}

type stubVMMonitorService struct {
	response model.VMMonitorQueryRangeResponse
	err      error
	lastReq  model.VMMonitorQueryRangeRequest
}

func (s stubVMMonitorService) QueryRange(_ context.Context, req model.VMMonitorQueryRangeRequest) (model.VMMonitorQueryRangeResponse, error) {
	s.lastReq = req
	if s.err != nil {
		return model.VMMonitorQueryRangeResponse{}, s.err
	}
	return s.response, nil
}

type responseEnvelope struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}
