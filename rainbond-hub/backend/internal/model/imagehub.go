package model

import (
	"io"
	"time"
)

type ImageHubConfig struct {
	Domain   string
	Username string
	Password string
}

type ImageHubStatusResponse struct {
	Enabled   bool   `json:"enabled"`
	Domain    string `json:"domain,omitempty"`
	Username  string `json:"username,omitempty"`
	Reachable bool   `json:"reachable"`
	Error     string `json:"error,omitempty"`
}

type ListImagesRequest struct {
	Repository string
	Tag        string
	Page       int
	PageSize   int
}

type ImageInfo struct {
	Repository string `json:"repository"`
	Tag        string `json:"tag"`
	Digest     string `json:"digest,omitempty"`
	MediaType  string `json:"mediaType,omitempty"`
	Size       int64  `json:"size,omitempty"`
}

type ImageRef struct {
	Repository string `json:"repository"`
	Tag        string `json:"tag"`
}

type ExportImagesRequest struct {
	Items []ImageRef `json:"items"`
}

type ExportTaskStatus string

const (
	ExportTaskStatusQueued    ExportTaskStatus = "queued"
	ExportTaskStatusRunning   ExportTaskStatus = "running"
	ExportTaskStatusCompleted ExportTaskStatus = "completed"
	ExportTaskStatusFailed    ExportTaskStatus = "failed"
)

type ExportTask struct {
	ID             string           `json:"id"`
	Status         ExportTaskStatus `json:"status"`
	Progress       int              `json:"progress"`
	CompletedItems int              `json:"completedItems"`
	TotalItems     int              `json:"totalItems"`
	Filename       string           `json:"filename,omitempty"`
	Error          string           `json:"error,omitempty"`
	CreatedAt      time.Time        `json:"createdAt"`
	UpdatedAt      time.Time        `json:"updatedAt"`
	FilePath       string           `json:"-"`
	ContentLength  int64            `json:"-"`
}

type ImportTaskStatus string

const (
	ImportTaskStatusQueued    ImportTaskStatus = "queued"
	ImportTaskStatusRunning   ImportTaskStatus = "running"
	ImportTaskStatusCompleted ImportTaskStatus = "completed"
	ImportTaskStatusFailed    ImportTaskStatus = "failed"
)

type ImportTaskEntry struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

type ImportPreview struct {
	ID        string            `json:"id"`
	Filename  string            `json:"filename"`
	Domain    string            `json:"domain"`
	Entries   []ImportTaskEntry `json:"entries"`
	CreatedAt time.Time         `json:"createdAt"`
	FilePath  string            `json:"-"`
	Cleanup   func()            `json:"-"`
}

type ImportTaskCreateRequest struct {
	PreviewID string `json:"previewID"`
}

type ImportTask struct {
	ID             string            `json:"id"`
	Status         ImportTaskStatus  `json:"status"`
	Progress       int               `json:"progress"`
	CompletedItems int               `json:"completedItems"`
	TotalItems     int               `json:"totalItems"`
	Filename       string            `json:"filename,omitempty"`
	Error          string            `json:"error,omitempty"`
	CreatedAt      time.Time         `json:"createdAt"`
	UpdatedAt      time.Time         `json:"updatedAt"`
	Entries        []ImportTaskEntry `json:"entries,omitempty"`
}

type ListImagesResponse struct {
	Items    []ImageInfo `json:"items"`
	Total    int         `json:"total"`
	Page     int         `json:"page"`
	PageSize int         `json:"pageSize"`
}

type RetagImageRequest struct {
	SourceTag    string `json:"sourceTag"`
	TargetTag    string `json:"targetTag"`
	DeleteSource bool   `json:"deleteSource"`
}

type ImportImageRequest struct {
	Repository string
	Tag        string
	Filename   string
	File       io.Reader
}

type ImportImageResponse struct {
	Message string `json:"message"`
}

type ExportImageResponse struct {
	Filename      string        `json:"filename,omitempty"`
	ContentType   string        `json:"contentType,omitempty"`
	ContentLength int64         `json:"-"`
	Body          io.ReadCloser `json:"-"`
	Cleanup       func() error  `json:"-"`
}

func (r ExportImageResponse) Close() error {
	var firstErr error

	if r.Body != nil {
		if err := r.Body.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if r.Cleanup != nil {
		if err := r.Cleanup(); err != nil && firstErr == nil {
			firstErr = err
		}
	}

	return firstErr
}

type ManifestPayload struct {
	Digest    string
	MediaType string
	Body      []byte
	Size      int64
}
