package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/model"
	"github.com/goodrain/rainbond-vm/backend/internal/service"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

type installStatusGetter interface {
	Get(context.Context) (model.InstallStatusResponse, error)
}

type kubeVirtConfigService interface {
	Get(context.Context) (model.KubeVirtConfigResponse, error)
	Update(context.Context, model.UpdateKubeVirtConfigRequest) (model.KubeVirtConfigResponse, error)
}

type vmMonitorService interface {
	QueryRange(context.Context, model.VMMonitorQueryRangeRequest) (model.VMMonitorQueryRangeResponse, error)
}

type apiResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

// New creates the HTTP API handler for the plugin backend.
func New(statusSvc installStatusGetter, kubeVirtSvc kubeVirtConfigService, vmMonitorSvc vmMonitorService) http.Handler {
	mux := http.NewServeMux()
	h := handler{
		statusSvc:    statusSvc,
		kubeVirtSvc:  kubeVirtSvc,
		vmMonitorSvc: vmMonitorSvc,
	}
	mux.HandleFunc("/api/v1/install/status", h.handleInstallStatus)
	mux.HandleFunc("/api/v1/kubevirt/config", h.handleKubeVirtConfig)
	mux.HandleFunc("/api/v1/vm/monitor/query_range", h.handleVMMonitorQueryRange)
	return mux
}

type handler struct {
	statusSvc    installStatusGetter
	kubeVirtSvc  kubeVirtConfigService
	vmMonitorSvc vmMonitorService
}

func (h handler) handleInstallStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	status, err := h.statusSvc.Get(r.Context())
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    200,
		Message: "success",
		Data:    status,
	})
}

func (h handler) handleKubeVirtConfig(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		resp, err := h.kubeVirtSvc.Get(r.Context())
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{
			Code:    200,
			Message: "success",
			Data:    resp,
		})
	case http.MethodPut:
		var req model.UpdateKubeVirtConfigRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		resp, err := h.kubeVirtSvc.Update(r.Context(), req)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{
			Code:    200,
			Message: "success",
			Data:    resp,
		})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h handler) handleVMMonitorQueryRange(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if h.vmMonitorSvc == nil {
		writeError(w, http.StatusNotImplemented, "vm monitor service not configured")
		return
	}

	query := r.URL.Query()
	serviceAlias := query.Get("service_alias")
	metricKey := query.Get("metric_key")
	if serviceAlias == "" || metricKey == "" {
		writeError(w, http.StatusBadRequest, "service_alias and metric_key are required")
		return
	}

	now := time.Now().Unix()
	start, err := parseInt64WithDefault(query.Get("start"), now-3600)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid start")
		return
	}
	end, err := parseInt64WithDefault(query.Get("end"), now)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid end")
		return
	}
	step := query.Get("step")
	if step == "" {
		step = "60s"
	}

	resp, err := h.vmMonitorSvc.QueryRange(r.Context(), model.VMMonitorQueryRangeRequest{
		TeamName:     query.Get("team_name"),
		RegionName:   query.Get("region_name"),
		ServiceAlias: serviceAlias,
		MetricKey:    metricKey,
		Start:        start,
		End:          end,
		Step:         step,
	})
	if err != nil {
		if errors.Is(err, service.ErrUnknownMetricKey) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeAPIError(w, err)
		return
	}

	writeJSON(w, http.StatusOK, apiResponse{
		Code:    200,
		Message: "success",
		Data:    resp,
	})
}

func writeAPIError(w http.ResponseWriter, err error) {
	switch {
	case apierrors.IsNotFound(err):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, context.Canceled):
		writeError(w, http.StatusRequestTimeout, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, apiResponse{
		Code:    status,
		Message: message,
	})
}

func writeJSON(w http.ResponseWriter, status int, payload apiResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func parseInt64WithDefault(raw string, fallback int64) (int64, error) {
	if raw == "" {
		return fallback, nil
	}
	return strconv.ParseInt(raw, 10, 64)
}
