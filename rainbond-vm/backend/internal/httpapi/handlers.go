package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/goodrain/rainbond-vm/backend/internal/model"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

type installStatusGetter interface {
	Get(context.Context) (model.InstallStatusResponse, error)
}

type kubeVirtConfigService interface {
	Get(context.Context) (model.KubeVirtConfigResponse, error)
	Update(context.Context, model.UpdateKubeVirtConfigRequest) (model.KubeVirtConfigResponse, error)
}

type apiResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

// New creates the HTTP API handler for the plugin backend.
func New(statusSvc installStatusGetter, kubeVirtSvc kubeVirtConfigService) http.Handler {
	mux := http.NewServeMux()
	h := handler{
		statusSvc:   statusSvc,
		kubeVirtSvc: kubeVirtSvc,
	}
	mux.HandleFunc("/api/v1/install/status", h.handleInstallStatus)
	mux.HandleFunc("/api/v1/kubevirt/config", h.handleKubeVirtConfig)
	return mux
}

type handler struct {
	statusSvc   installStatusGetter
	kubeVirtSvc kubeVirtConfigService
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
