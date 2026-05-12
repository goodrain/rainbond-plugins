package service

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
)

func TestImportImageCopiesArchiveAndDelegates(t *testing.T) {
	registry := &stubRegistryClient{}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	_, err := svc.ImportImage(context.Background(), model.ImportImageRequest{
		Repository: "library/demo",
		Tag:        "latest",
		Filename:   "demo.tar",
		File:       bytes.NewBufferString("archive-body"),
	})
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}

	if registry.importRepository != "library/demo" || registry.importTag != "latest" {
		t.Fatalf("unexpected import target repository=%q tag=%q", registry.importRepository, registry.importTag)
	}
	if string(registry.importArchiveBody) != "archive-body" {
		t.Fatalf("unexpected archive content %q", string(registry.importArchiveBody))
	}
}

func TestListImagesReturnsReachabilityErrorBeforeListing(t *testing.T) {
	registry := &stubRegistryClient{
		pingErr: errors.New("lookup goodrain.me on 10.43.0.10:53: no such host"),
	}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	_, err := svc.ListImages(context.Background(), model.ListImagesRequest{
		Page:     1,
		PageSize: 20,
	})
	if err == nil {
		t.Fatal("expected error, got nil")
	}
	if err.Error() != ErrImageHubUnreachable.Error()+": lookup goodrain.me on 10.43.0.10:53: no such host" {
		t.Fatalf("unexpected error %v", err)
	}
}

func TestExportImageReturnsStreamAndFilename(t *testing.T) {
	registry := &stubRegistryClient{}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	resp, err := svc.ExportImage(context.Background(), "team/demo/app", "stable")
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}
	defer resp.Close()

	if resp.Filename != "team-demo-app-stable.tar" {
		t.Fatalf("unexpected filename %q", resp.Filename)
	}

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read export body: %v", err)
	}
	if string(data) != "export-body" {
		t.Fatalf("unexpected export body %q", string(data))
	}
}

func TestExportImagesReturnsCombinedArchive(t *testing.T) {
	registry := &stubRegistryClient{}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	resp, err := svc.ExportImages(context.Background(), []model.ImageRef{
		{Repository: "library/nginx", Tag: "1.27"},
		{Repository: "library/busybox", Tag: "1.36"},
	})
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}
	defer resp.Close()

	if resp.Filename != "rainbond-hub-export-2-images.tar" {
		t.Fatalf("unexpected filename %q", resp.Filename)
	}
	if len(registry.exportItems) != 2 {
		t.Fatalf("unexpected export items %+v", registry.exportItems)
	}

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read export body: %v", err)
	}
	if string(data) != "export-body" {
		t.Fatalf("unexpected export body %q", string(data))
	}
}

func TestCreateExportTaskCompletesAndCanBeDownloaded(t *testing.T) {
	registry := &stubRegistryClient{}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	task, err := svc.CreateExportTask(context.Background(), []model.ImageRef{
		{Repository: "library/nginx", Tag: "1.27"},
		{Repository: "library/busybox", Tag: "1.36"},
	})
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}

	var current model.ExportTask
	for i := 0; i < 20; i++ {
		current, err = svc.GetExportTask(context.Background(), task.ID)
		if err != nil {
			t.Fatalf("get export task: %v", err)
		}
		if current.Status == model.ExportTaskStatusCompleted {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	if current.Status != model.ExportTaskStatusCompleted {
		t.Fatalf("expected completed task, got %+v", current)
	}

	resp, err := svc.DownloadExportTask(context.Background(), task.ID)
	if err != nil {
		t.Fatalf("download export task: %v", err)
	}
	defer resp.Close()

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read download body: %v", err)
	}
	if string(data) != "export-body" {
		t.Fatalf("unexpected download body %q", string(data))
	}
}

func TestCreateImportPreviewAndImportTaskRewritesRegistryDomainAndImportsAllImages(t *testing.T) {
	registry := &stubRegistryClient{}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	preview, err := svc.CreateImportPreview(context.Background(), model.ImportImageRequest{
		Filename: "images.tar",
		File:     bytes.NewBuffer(importTaskArchiveFixture(t)),
	})
	if err != nil {
		t.Fatalf("expected no error, got %v", err)
	}
	if len(preview.Entries) != 2 {
		t.Fatalf("unexpected preview entries %+v", preview.Entries)
	}
	if preview.Entries[0].Target != "goodrain.me/zqh/nginx:latest" {
		t.Fatalf("unexpected preview target %+v", preview.Entries[0])
	}

	task, err := svc.CreateImportTaskFromPreview(context.Background(), preview.ID)
	if err != nil {
		t.Fatalf("create import task from preview: %v", err)
	}

	var current model.ImportTask
	for i := 0; i < 20; i++ {
		current, err = svc.GetImportTask(context.Background(), task.ID)
		if err != nil {
			t.Fatalf("get import task: %v", err)
		}
		if current.Status == model.ImportTaskStatusCompleted {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	if current.Status != model.ImportTaskStatusCompleted {
		t.Fatalf("expected completed task, got %+v", current)
	}
	if len(registry.importArchiveImages) != 2 {
		t.Fatalf("unexpected imported images %+v", registry.importArchiveImages)
	}
	if registry.importArchiveImages[0].Source != "aliyun/zqh/nginx:latest" || registry.importArchiveImages[0].Target != "zqh/nginx:latest" {
		t.Fatalf("unexpected first import rewrite %+v", registry.importArchiveImages[0])
	}
	if registry.importArchiveImages[1].Source != "nginx:1.27" || registry.importArchiveImages[1].Target != "nginx:1.27" {
		t.Fatalf("unexpected second import rewrite %+v", registry.importArchiveImages[1])
	}
}

func TestExportTaskPersistsAcrossServiceRestart(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "tasks.db")
	t.Setenv("RAINBOND_HUB_DB_PATH", dbPath)

	registry := &stubRegistryClient{}
	svc := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	task, err := svc.CreateExportTask(context.Background(), []model.ImageRef{
		{Repository: "library/nginx", Tag: "1.27"},
	})
	if err != nil {
		t.Fatalf("create export task: %v", err)
	}

	var current model.ExportTask
	for i := 0; i < 20; i++ {
		current, err = svc.GetExportTask(context.Background(), task.ID)
		if err != nil {
			t.Fatalf("get export task: %v", err)
		}
		if current.Status == model.ExportTaskStatusCompleted {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}

	svcRestarted := newTestImageHubService(t, stubClusterReader{
		cfg: model.ImageHubConfig{
			Domain:   "goodrain.me",
			Username: "admin",
			Password: "secret",
		},
	}, registry)

	reloaded, err := svcRestarted.GetExportTask(context.Background(), task.ID)
	if err != nil {
		t.Fatalf("reload export task: %v", err)
	}
	if reloaded.ID != task.ID {
		t.Fatalf("unexpected reloaded task %+v", reloaded)
	}
}

type stubClusterReader struct {
	cfg model.ImageHubConfig
	err error
}

func newTestImageHubService(t *testing.T, reader stubClusterReader, registry *stubRegistryClient) *ImageHubService {
	t.Helper()
	if os.Getenv("RAINBOND_HUB_DB_PATH") == "" {
		t.Setenv("RAINBOND_HUB_DB_PATH", filepath.Join(t.TempDir(), "tasks.db"))
	}
	svc, err := NewImageHubService(reader, registry)
	if err != nil {
		t.Fatalf("new image hub service: %v", err)
	}
	return svc
}

func (s stubClusterReader) GetImageHubConfig(context.Context) (model.ImageHubConfig, error) {
	return s.cfg, s.err
}

type stubRegistryClient struct {
	pingErr             error
	importRepository    string
	importTag           string
	importArchivePath   string
	importArchiveBody   []byte
	exportItems         []model.ImageRef
	importArchiveImages []importArchiveImageCall
}

type importArchiveImageCall struct {
	Source string
	Target string
}

func (s *stubRegistryClient) Ping(context.Context, model.ImageHubConfig) error {
	return s.pingErr
}

func (s *stubRegistryClient) ListRepositories(context.Context, model.ImageHubConfig) ([]string, error) {
	return nil, nil
}

func (s *stubRegistryClient) ListTags(context.Context, model.ImageHubConfig, string) ([]string, error) {
	return nil, nil
}

func (s *stubRegistryClient) GetManifest(context.Context, model.ImageHubConfig, string, string) (model.ManifestPayload, error) {
	return model.ManifestPayload{}, nil
}

func (s *stubRegistryClient) PutManifest(context.Context, model.ImageHubConfig, string, string, string, []byte) error {
	return nil
}

func (s *stubRegistryClient) DeleteManifest(context.Context, model.ImageHubConfig, string, string) error {
	return nil
}

func (s *stubRegistryClient) ImportArchive(_ context.Context, _ model.ImageHubConfig, repository, tag, archivePath string) error {
	s.importRepository = repository
	s.importTag = tag
	s.importArchivePath = archivePath
	data, err := os.ReadFile(archivePath)
	if err != nil {
		return err
	}
	s.importArchiveBody = data
	return nil
}

func (s *stubRegistryClient) ImportArchiveImage(_ context.Context, _ model.ImageHubConfig, archivePath, sourceRef, repository, tag string) error {
	s.importArchiveImages = append(s.importArchiveImages, importArchiveImageCall{
		Source: sourceRef,
		Target: repository + ":" + tag,
	})
	return nil
}

func (s *stubRegistryClient) ExportArchive(_ context.Context, _ model.ImageHubConfig, repository, tag, archivePath string) error {
	return os.WriteFile(archivePath, []byte("export-body"), 0o600)
}

func (s *stubRegistryClient) ExportArchives(_ context.Context, _ model.ImageHubConfig, items []model.ImageRef, archivePath string, onProgress func(int, int)) error {
	s.exportItems = items
	if onProgress != nil {
		onProgress(len(items), len(items))
	}
	return os.WriteFile(archivePath, []byte("export-body"), 0o600)
}

func TestValidateImportFilename(t *testing.T) {
	cases := []struct {
		filename string
		valid    bool
	}{
		{filename: "demo.tar", valid: true},
		{filename: "demo.tar.gz", valid: true},
		{filename: "demo.tgz", valid: true},
		{filename: "demo.txt", valid: false},
	}

	for _, tc := range cases {
		if got := ValidateImportFilename(tc.filename); got != tc.valid {
			t.Fatalf("ValidateImportFilename(%q)=%v, want %v", tc.filename, got, tc.valid)
		}
	}
}

func TestBuildArchiveFilename(t *testing.T) {
	got := buildArchiveFilename("team/demo/app", "stable")
	if got != filepath.Clean("team-demo-app-stable.tar") {
		t.Fatalf("unexpected archive filename %q", got)
	}
}

func importTaskArchiveFixture(t *testing.T) []byte {
	t.Helper()
	manifest := []map[string]any{
		{
			"Config":   "config-1.json",
			"RepoTags": []string{"aliyun/zqh/nginx:latest"},
			"Layers":   []string{},
		},
		{
			"Config":   "config-2.json",
			"RepoTags": []string{"nginx:1.27"},
			"Layers":   []string{},
		},
	}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatalf("marshal manifest: %v", err)
	}

	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	if err := tw.WriteHeader(&tar.Header{
		Name: "manifest.json",
		Mode: 0o600,
		Size: int64(len(manifestBytes)),
	}); err != nil {
		t.Fatalf("write manifest header: %v", err)
	}
	if _, err := tw.Write(manifestBytes); err != nil {
		t.Fatalf("write manifest: %v", err)
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("close tar writer: %v", err)
	}
	return buf.Bytes()
}
