package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
	"github.com/goodrain/rainbond-hub/backend/internal/service"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

const (
	maxUploadSize   = 2 << 30
	maxUploadMemory = 32 << 20
)

type imageHubService interface {
	GetStatus(context.Context) (model.ImageHubStatusResponse, error)
	ListImages(context.Context, model.ListImagesRequest) (model.ListImagesResponse, error)
	GetImage(context.Context, string, string) (model.ImageInfo, error)
	RetagImage(context.Context, string, model.RetagImageRequest) (model.ImageInfo, error)
	DeleteImage(context.Context, string, string) error
	ImportImage(context.Context, model.ImportImageRequest) (model.ImportImageResponse, error)
	ExportImage(context.Context, string, string) (model.ExportImageResponse, error)
	ExportImages(context.Context, []model.ImageRef) (model.ExportImageResponse, error)
	CreateExportTask(context.Context, []model.ImageRef) (model.ExportTask, error)
	GetExportTask(context.Context, string) (model.ExportTask, error)
	ListExportTasks(context.Context) ([]model.ExportTask, error)
	DownloadExportTask(context.Context, string) (model.ExportImageResponse, error)
	CreateImportPreview(context.Context, model.ImportImageRequest) (model.ImportPreview, error)
	CreateImportTaskFromPreview(context.Context, string) (model.ImportTask, error)
	GetImportTask(context.Context, string) (model.ImportTask, error)
	ListImportTasks(context.Context) ([]model.ImportTask, error)
}

type apiResponse struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func New(imageHubSvc imageHubService) http.Handler {
	mux := http.NewServeMux()
	h := handler{imageHubSvc: imageHubSvc}
	mux.HandleFunc("/api/v1/imagehub/status", h.handleStatus)
	mux.HandleFunc("/api/v1/export-tasks", h.handleExportTasks)
	mux.HandleFunc("/api/v1/export-tasks/", h.handleExportTaskRoute)
	mux.HandleFunc("/api/v1/import-previews", h.handleImportPreviews)
	mux.HandleFunc("/api/v1/import-tasks", h.handleImportTasks)
	mux.HandleFunc("/api/v1/import-tasks/", h.handleImportTaskRoute)
	mux.HandleFunc("/api/v1/images/import", h.handleImport)
	mux.HandleFunc("/api/v1/images/export", h.handleBatchExport)
	mux.HandleFunc("/api/v1/images", h.handleImages)
	mux.HandleFunc("/api/v1/images/", h.handleImageRoute)
	return mux
}

type handler struct {
	imageHubSvc imageHubService
}

func (h handler) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	status, err := h.imageHubSvc.GetStatus(r.Context())
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    status,
	})
}

func (h handler) handleImages(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	page, err := parseIntWithDefault(r.URL.Query().Get("page"), 1)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid page")
		return
	}
	pageSize, err := parseIntWithDefault(r.URL.Query().Get("page_size"), 20)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid page_size")
		return
	}

	resp, err := h.imageHubSvc.ListImages(r.Context(), model.ListImagesRequest{
		Repository: strings.TrimSpace(r.URL.Query().Get("repository")),
		Tag:        strings.TrimSpace(r.URL.Query().Get("tag")),
		Page:       page,
		PageSize:   pageSize,
	})
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    resp,
	})
}

func (h handler) handleImageRoute(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/v1/images/")
	switch {
	case strings.HasSuffix(path, "/retag"):
		h.handleRetag(w, r, strings.TrimSuffix(path, "/retag"))
	case strings.Contains(path, "/tags/") && strings.HasSuffix(path, "/export"):
		repository, tag, ok := parseRepositoryAndTag(strings.TrimSuffix(path, "/export"))
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid image path")
			return
		}
		h.handleExport(w, r, repository, tag)
	case strings.Contains(path, "/tags/"):
		repository, tag, ok := parseRepositoryAndTag(path)
		if !ok {
			writeError(w, http.StatusBadRequest, "invalid image path")
			return
		}
		switch r.Method {
		case http.MethodGet:
			h.handleGetImage(w, r, repository, tag)
		case http.MethodDelete:
			h.handleDeleteImage(w, r, repository, tag)
		default:
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		}
	default:
		writeError(w, http.StatusNotFound, "not found")
	}
}

func (h handler) handleGetImage(w http.ResponseWriter, r *http.Request, repository, tag string) {
	info, err := h.imageHubSvc.GetImage(r.Context(), repository, tag)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    info,
	})
}

func (h handler) handleRetag(w http.ResponseWriter, r *http.Request, repository string) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req model.RetagImageRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	info, err := h.imageHubSvc.RetagImage(r.Context(), repository, req)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    info,
	})
}

func (h handler) handleDeleteImage(w http.ResponseWriter, r *http.Request, repository, tag string) {
	if err := h.imageHubSvc.DeleteImage(r.Context(), repository, tag); err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
	})
}

func (h handler) handleImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadSize)
	if err := r.ParseMultipartForm(maxUploadMemory); err != nil {
		writeError(w, http.StatusBadRequest, "invalid multipart body")
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "file is required")
		return
	}
	defer file.Close()

	if !service.ValidateImportFilename(header.Filename) {
		writeError(w, http.StatusBadRequest, "unsupported archive format")
		return
	}

	resp, err := h.imageHubSvc.ImportImage(r.Context(), model.ImportImageRequest{
		Repository: strings.TrimSpace(r.FormValue("repository")),
		Tag:        strings.TrimSpace(r.FormValue("tag")),
		Filename:   header.Filename,
		File:       file,
	})
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    resp,
	})
}

func (h handler) handleImportPreviews(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadSize)
	if err := r.ParseMultipartForm(maxUploadMemory); err != nil {
		writeError(w, http.StatusBadRequest, "invalid multipart body")
		return
	}

	file, header, err := r.FormFile("file")
	if err != nil {
		writeError(w, http.StatusBadRequest, "file is required")
		return
	}
	defer file.Close()

	if !service.ValidateImportFilename(header.Filename) {
		writeError(w, http.StatusBadRequest, "unsupported archive format")
		return
	}

	preview, err := h.imageHubSvc.CreateImportPreview(r.Context(), model.ImportImageRequest{
		Filename: header.Filename,
		File:     file,
	})
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    preview,
	})
}

func (h handler) handleImportTasks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		tasks, err := h.imageHubSvc.ListImportTasks(r.Context())
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{
			Code:    http.StatusOK,
			Message: "success",
			Data:    tasks,
		})
	case http.MethodPost:
		var req model.ImportTaskCreateRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		task, err := h.imageHubSvc.CreateImportTaskFromPreview(r.Context(), strings.TrimSpace(req.PreviewID))
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusAccepted, apiResponse{
			Code:    http.StatusAccepted,
			Message: "accepted",
			Data:    task,
		})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h handler) handleExport(w http.ResponseWriter, r *http.Request, repository, tag string) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	resp, err := h.imageHubSvc.ExportImage(r.Context(), repository, tag)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer resp.Close()

	if resp.Body != nil {
		if resp.ContentType != "" {
			w.Header().Set("Content-Type", resp.ContentType)
		}
		if resp.Filename != "" {
			w.Header().Set("Content-Disposition", `attachment; filename="`+resp.Filename+`"`)
		}
		if resp.ContentLength > 0 {
			w.Header().Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
		}
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, resp.Body)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    resp,
	})
}

func (h handler) handleBatchExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var req model.ExportImagesRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if len(req.Items) == 0 {
		writeError(w, http.StatusBadRequest, service.ErrInvalidExportItems.Error())
		return
	}

	resp, err := h.imageHubSvc.ExportImages(r.Context(), req.Items)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer resp.Close()

	if resp.ContentType != "" {
		w.Header().Set("Content-Type", resp.ContentType)
	}
	if resp.Filename != "" {
		w.Header().Set("Content-Disposition", `attachment; filename="`+resp.Filename+`"`)
	}
	if resp.ContentLength > 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, resp.Body)
}

func (h handler) handleExportTasks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		tasks, err := h.imageHubSvc.ListExportTasks(r.Context())
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, apiResponse{
			Code:    http.StatusOK,
			Message: "success",
			Data:    tasks,
		})
	case http.MethodPost:
		var req model.ExportImagesRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid request body")
			return
		}
		task, err := h.imageHubSvc.CreateExportTask(r.Context(), req.Items)
		if err != nil {
			writeAPIError(w, err)
			return
		}
		writeJSON(w, http.StatusAccepted, apiResponse{
			Code:    http.StatusAccepted,
			Message: "accepted",
			Data:    task,
		})
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func (h handler) handleExportTaskRoute(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/v1/export-tasks/")
	if path == "" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if strings.HasSuffix(path, "/download") {
		taskID := strings.TrimSuffix(path, "/download")
		taskID = strings.Trim(taskID, "/")
		h.handleDownloadExportTask(w, r, taskID)
		return
	}
	taskID := strings.Trim(path, "/")
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	task, err := h.imageHubSvc.GetExportTask(r.Context(), taskID)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    task,
	})
}

func (h handler) handleImportTaskRoute(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/v1/import-tasks/")
	taskID := strings.Trim(path, "/")
	if taskID == "" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	task, err := h.imageHubSvc.GetImportTask(r.Context(), taskID)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, apiResponse{
		Code:    http.StatusOK,
		Message: "success",
		Data:    task,
	})
}

func (h handler) handleDownloadExportTask(w http.ResponseWriter, r *http.Request, taskID string) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	resp, err := h.imageHubSvc.DownloadExportTask(r.Context(), taskID)
	if err != nil {
		writeAPIError(w, err)
		return
	}
	defer resp.Close()

	if resp.ContentType != "" {
		w.Header().Set("Content-Type", resp.ContentType)
	}
	if resp.Filename != "" {
		w.Header().Set("Content-Disposition", `attachment; filename="`+resp.Filename+`"`)
	}
	if resp.ContentLength > 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, resp.Body)
}

func writeAPIError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, service.ErrNotImplemented):
		writeError(w, http.StatusNotImplemented, err.Error())
	case errors.Is(err, service.ErrImageHubNotConfigured):
		writeError(w, http.StatusPreconditionFailed, err.Error())
	case errors.Is(err, service.ErrImageHubUnreachable):
		writeError(w, http.StatusPreconditionFailed, err.Error())
	case errors.Is(err, service.ErrExportTaskNotReady):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, service.ErrInvalidRepository), errors.Is(err, service.ErrInvalidTag), errors.Is(err, service.ErrInvalidPagination), errors.Is(err, service.ErrInvalidExportItems), errors.Is(err, service.ErrInvalidImportArchive):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, service.ErrExportTaskNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, service.ErrImportTaskNotFound):
		writeError(w, http.StatusNotFound, err.Error())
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

func parseRepositoryAndTag(path string) (string, string, bool) {
	parts := strings.SplitN(path, "/tags/", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	repository := strings.Trim(parts[0], "/")
	tag := strings.Trim(parts[1], "/")
	if repository == "" || tag == "" {
		return "", "", false
	}
	return repository, tag, true
}

func parseIntWithDefault(raw string, fallback int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	return strconv.Atoi(raw)
}
