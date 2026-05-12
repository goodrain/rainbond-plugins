package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
	"github.com/goodrain/rainbond-hub/backend/internal/service"
)

func TestGetImageHubStatus(t *testing.T) {
	handler := New(&stubImageHubService{
		status: model.ImageHubStatusResponse{
			Enabled:   true,
			Domain:    "goodrain.me",
			Username:  "admin",
			Reachable: true,
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/imagehub/status", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}

	var payload responseEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload.Code != http.StatusOK {
		t.Fatalf("expected code 200, got %d", payload.Code)
	}

	var data model.ImageHubStatusResponse
	if err := json.Unmarshal(payload.Data, &data); err != nil {
		t.Fatalf("decode status data: %v", err)
	}
	if !data.Enabled || !data.Reachable || data.Domain != "goodrain.me" {
		t.Fatalf("unexpected status %+v", data)
	}
}

func TestListImages(t *testing.T) {
	svc := &stubImageHubService{
		listResponse: model.ListImagesResponse{
			Items: []model.ImageInfo{
				{Repository: "library/nginx", Tag: "1.27", Digest: "sha256:demo"},
			},
			Total:    1,
			Page:     2,
			PageSize: 10,
		},
	}
	handler := New(svc)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/images?repository=nginx&tag=1&page=2&page_size=10", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if svc.lastListRequest.Repository != "nginx" || svc.lastListRequest.Tag != "1" {
		t.Fatalf("unexpected list filters %+v", svc.lastListRequest)
	}
	if svc.lastListRequest.Page != 2 || svc.lastListRequest.PageSize != 10 {
		t.Fatalf("unexpected pagination %+v", svc.lastListRequest)
	}
}

func TestListImagesReturnsPreconditionFailedWhenRegistryUnreachable(t *testing.T) {
	handler := New(&stubImageHubService{
		listErr: fmt.Errorf("%w: lookup goodrain.me", service.ErrImageHubUnreachable),
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/images?page=1&page_size=20", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusPreconditionFailed {
		t.Fatalf("expected 412, got %d", rec.Code)
	}
}

func TestGetImageDetailParsesNestedRepository(t *testing.T) {
	svc := &stubImageHubService{
		detailResponse: model.ImageInfo{
			Repository: "team/demo/app",
			Tag:        "stable",
			Digest:     "sha256:detail",
		},
	}
	handler := New(svc)

	req := httptest.NewRequest(http.MethodGet, "/api/v1/images/team/demo/app/tags/stable", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if svc.lastDetailRepository != "team/demo/app" || svc.lastDetailTag != "stable" {
		t.Fatalf("unexpected detail args repository=%q tag=%q", svc.lastDetailRepository, svc.lastDetailTag)
	}
}

func TestRetagImage(t *testing.T) {
	svc := &stubImageHubService{
		retagResponse: model.ImageInfo{
			Repository: "library/nginx",
			Tag:        "stable",
			Digest:     "sha256:new",
		},
	}
	handler := New(svc)

	req := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/images/library/nginx/retag",
		bytes.NewBufferString(`{"sourceTag":"1.27","targetTag":"stable","deleteSource":true}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if svc.lastRetagRepository != "library/nginx" {
		t.Fatalf("unexpected repository %q", svc.lastRetagRepository)
	}
	if svc.lastRetagRequest.SourceTag != "1.27" || svc.lastRetagRequest.TargetTag != "stable" || !svc.lastRetagRequest.DeleteSource {
		t.Fatalf("unexpected retag request %+v", svc.lastRetagRequest)
	}
}

func TestDeleteImage(t *testing.T) {
	svc := &stubImageHubService{}
	handler := New(svc)

	req := httptest.NewRequest(http.MethodDelete, "/api/v1/images/library/nginx/tags/1.27", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if svc.lastDeleteRepository != "library/nginx" || svc.lastDeleteTag != "1.27" {
		t.Fatalf("unexpected delete args repository=%q tag=%q", svc.lastDeleteRepository, svc.lastDeleteTag)
	}
}

func TestImportImageRejectsInvalidExtension(t *testing.T) {
	handler := New(&stubImageHubService{})

	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	if err := writer.WriteField("repository", "library/nginx"); err != nil {
		t.Fatalf("write repository: %v", err)
	}
	if err := writer.WriteField("tag", "latest"); err != nil {
		t.Fatalf("write tag: %v", err)
	}
	part, err := writer.CreateFormFile("file", "image.txt")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := io.Copy(part, strings.NewReader("demo")); err != nil {
		t.Fatalf("write form file: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close writer: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/images/import", body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestExportImageReturnsNotImplemented(t *testing.T) {
	handler := New(&stubImageHubService{
		exportErr: service.ErrNotImplemented,
	})

	req := httptest.NewRequest(http.MethodPost, "/api/v1/images/library/nginx/tags/1.27/export", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotImplemented {
		t.Fatalf("expected 501, got %d", rec.Code)
	}
}

func TestBatchExportImagesReturnsTarStream(t *testing.T) {
	handler := New(&stubImageHubService{
		batchExportResponse: model.ExportImageResponse{
			Filename:      "rainbond-hub-export-2-images.tar",
			ContentType:   "application/x-tar",
			ContentLength: int64(len("bundle")),
			Body:          io.NopCloser(strings.NewReader("bundle")),
		},
	})

	req := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/images/export",
		bytes.NewBufferString(`{"items":[{"repository":"library/nginx","tag":"1.27"},{"repository":"library/busybox","tag":"1.36"}]}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "rainbond-hub-export-2-images.tar") {
		t.Fatalf("unexpected content disposition %q", rec.Header().Get("Content-Disposition"))
	}
	if rec.Body.String() != "bundle" {
		t.Fatalf("unexpected response body %q", rec.Body.String())
	}
}

func TestBatchExportImagesRejectsEmptyItems(t *testing.T) {
	handler := New(&stubImageHubService{})

	req := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/images/export",
		bytes.NewBufferString(`{"items":[]}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d", rec.Code)
	}
}

func TestCreateExportTaskReturnsAccepted(t *testing.T) {
	handler := New(&stubImageHubService{
		createTaskResponse: model.ExportTask{
			ID:             "task-1",
			Status:         model.ExportTaskStatusQueued,
			Progress:       0,
			CompletedItems: 0,
			TotalItems:     2,
			Filename:       "rainbond-hub-export-2-images.tar",
			CreatedAt:      time.Unix(1, 0).UTC(),
			UpdatedAt:      time.Unix(1, 0).UTC(),
		},
	})

	req := httptest.NewRequest(
		http.MethodPost,
		"/api/v1/export-tasks",
		bytes.NewBufferString(`{"items":[{"repository":"library/nginx","tag":"1.27"},{"repository":"library/busybox","tag":"1.36"}]}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d", rec.Code)
	}
}

func TestGetExportTaskReturnsTask(t *testing.T) {
	handler := New(&stubImageHubService{
		getTaskResponse: model.ExportTask{
			ID:             "task-1",
			Status:         model.ExportTaskStatusCompleted,
			Progress:       100,
			CompletedItems: 2,
			TotalItems:     2,
			Filename:       "rainbond-hub-export-2-images.tar",
			CreatedAt:      time.Unix(1, 0).UTC(),
			UpdatedAt:      time.Unix(2, 0).UTC(),
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/export-tasks/task-1", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestDownloadExportTaskStreamsFile(t *testing.T) {
	handler := New(&stubImageHubService{
		downloadTaskResponse: model.ExportImageResponse{
			Filename:      "rainbond-hub-export-2-images.tar",
			ContentType:   "application/x-tar",
			ContentLength: int64(len("download")),
			Body:          io.NopCloser(strings.NewReader("download")),
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/export-tasks/task-1/download", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Body.String() != "download" {
		t.Fatalf("unexpected body %q", rec.Body.String())
	}
}

func TestCreateImportPreviewReturnsPreview(t *testing.T) {
	handler := New(&stubImageHubService{
		createImportPreviewResponse: model.ImportPreview{
			ID:       "preview-1",
			Filename: "images.tar",
			Domain:   "goodrain.me",
			Entries: []model.ImportTaskEntry{
				{Source: "aliyun/zqh/nginx:latest", Target: "goodrain.me/zqh/nginx:latest", Status: "queued"},
			},
			CreatedAt: time.Unix(1, 0).UTC(),
		},
	})

	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	part, err := writer.CreateFormFile("file", "images.tar")
	if err != nil {
		t.Fatalf("create form file: %v", err)
	}
	if _, err := io.Copy(part, strings.NewReader("demo")); err != nil {
		t.Fatalf("write form file: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close writer: %v", err)
	}

	req := httptest.NewRequest(http.MethodPost, "/api/v1/import-previews", body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestCreateImportTaskFromPreviewReturnsAccepted(t *testing.T) {
	handler := New(&stubImageHubService{
		createImportTaskResponse: model.ImportTask{
			ID:             "import-1",
			Status:         model.ImportTaskStatusQueued,
			Progress:       0,
			CompletedItems: 0,
			TotalItems:     2,
			Filename:       "images.tar",
			CreatedAt:      time.Unix(1, 0).UTC(),
			UpdatedAt:      time.Unix(1, 0).UTC(),
		},
	})

	req := httptest.NewRequest(http.MethodPost, "/api/v1/import-tasks", bytes.NewBufferString(`{"previewID":"preview-1"}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d", rec.Code)
	}
}

func TestGetImportTaskReturnsTask(t *testing.T) {
	handler := New(&stubImageHubService{
		getImportTaskResponse: model.ImportTask{
			ID:             "import-1",
			Status:         model.ImportTaskStatusCompleted,
			Progress:       100,
			CompletedItems: 2,
			TotalItems:     2,
			Filename:       "images.tar",
			CreatedAt:      time.Unix(1, 0).UTC(),
			UpdatedAt:      time.Unix(2, 0).UTC(),
		},
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/import-tasks/import-1", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

type stubImageHubService struct {
	status                      model.ImageHubStatusResponse
	statusErr                   error
	listResponse                model.ListImagesResponse
	listErr                     error
	lastListRequest             model.ListImagesRequest
	detailResponse              model.ImageInfo
	detailErr                   error
	lastDetailRepository        string
	lastDetailTag               string
	retagResponse               model.ImageInfo
	retagErr                    error
	lastRetagRepository         string
	lastRetagRequest            model.RetagImageRequest
	deleteErr                   error
	lastDeleteRepository        string
	lastDeleteTag               string
	importErr                   error
	exportErr                   error
	batchExportErr              error
	batchExportResponse         model.ExportImageResponse
	lastBatchExportItems        []model.ImageRef
	createTaskErr               error
	createTaskResponse          model.ExportTask
	getTaskErr                  error
	getTaskResponse             model.ExportTask
	downloadTaskErr             error
	downloadTaskResponse        model.ExportImageResponse
	createImportPreviewErr      error
	createImportPreviewResponse model.ImportPreview
	createImportTaskErr         error
	createImportTaskResponse    model.ImportTask
	getImportTaskErr            error
	getImportTaskResponse       model.ImportTask
}

func (s *stubImageHubService) GetStatus(context.Context) (model.ImageHubStatusResponse, error) {
	return s.status, s.statusErr
}

func (s *stubImageHubService) ListImages(_ context.Context, req model.ListImagesRequest) (model.ListImagesResponse, error) {
	s.lastListRequest = req
	return s.listResponse, s.listErr
}

func (s *stubImageHubService) GetImage(_ context.Context, repository, tag string) (model.ImageInfo, error) {
	s.lastDetailRepository = repository
	s.lastDetailTag = tag
	return s.detailResponse, s.detailErr
}

func (s *stubImageHubService) RetagImage(_ context.Context, repository string, req model.RetagImageRequest) (model.ImageInfo, error) {
	s.lastRetagRepository = repository
	s.lastRetagRequest = req
	return s.retagResponse, s.retagErr
}

func (s *stubImageHubService) DeleteImage(_ context.Context, repository, tag string) error {
	s.lastDeleteRepository = repository
	s.lastDeleteTag = tag
	return s.deleteErr
}

func (s *stubImageHubService) ImportImage(context.Context, model.ImportImageRequest) (model.ImportImageResponse, error) {
	return model.ImportImageResponse{}, s.importErr
}

func (s *stubImageHubService) ExportImage(context.Context, string, string) (model.ExportImageResponse, error) {
	return model.ExportImageResponse{}, s.exportErr
}

func (s *stubImageHubService) ExportImages(_ context.Context, items []model.ImageRef) (model.ExportImageResponse, error) {
	s.lastBatchExportItems = items
	return s.batchExportResponse, s.batchExportErr
}

func (s *stubImageHubService) CreateExportTask(_ context.Context, items []model.ImageRef) (model.ExportTask, error) {
	s.lastBatchExportItems = items
	return s.createTaskResponse, s.createTaskErr
}

func (s *stubImageHubService) GetExportTask(context.Context, string) (model.ExportTask, error) {
	return s.getTaskResponse, s.getTaskErr
}

func (s *stubImageHubService) ListExportTasks(context.Context) ([]model.ExportTask, error) {
	return nil, nil
}

func (s *stubImageHubService) DownloadExportTask(context.Context, string) (model.ExportImageResponse, error) {
	return s.downloadTaskResponse, s.downloadTaskErr
}

func (s *stubImageHubService) CreateImportPreview(_ context.Context, req model.ImportImageRequest) (model.ImportPreview, error) {
	return s.createImportPreviewResponse, s.createImportPreviewErr
}

func (s *stubImageHubService) CreateImportTaskFromPreview(_ context.Context, previewID string) (model.ImportTask, error) {
	return s.createImportTaskResponse, s.createImportTaskErr
}

func (s *stubImageHubService) GetImportTask(context.Context, string) (model.ImportTask, error) {
	return s.getImportTaskResponse, s.getImportTaskErr
}

func (s *stubImageHubService) ListImportTasks(context.Context) ([]model.ImportTask, error) {
	return nil, nil
}

type responseEnvelope struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}
