package service

import (
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/goodrain/rainbond-hub/backend/internal/model"
	"github.com/google/go-containerregistry/pkg/v1/tarball"
)

var (
	ErrImageHubNotConfigured = errors.New("imageHub not configured")
	ErrImageHubUnreachable   = errors.New("imageHub unreachable")
	ErrInvalidRepository     = errors.New("invalid repository")
	ErrInvalidTag            = errors.New("invalid tag")
	ErrInvalidPagination     = errors.New("invalid pagination")
	ErrInvalidExportItems    = errors.New("export items are required")
	ErrInvalidImportArchive  = errors.New("import archive does not contain tagged images")
	ErrExportTaskNotFound    = errors.New("export task not found")
	ErrExportTaskNotReady    = errors.New("export task is not ready")
	ErrImportTaskNotFound    = errors.New("import task not found")
	ErrImportPreviewNotFound = errors.New("import preview not found")
	ErrNotImplemented        = errors.New("not implemented")

	repositoryPattern = regexp.MustCompile(`^[a-z0-9]+(?:[._/-][a-z0-9]+)*$`)
	tagPattern        = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
)

type clusterConfigReader interface {
	GetImageHubConfig(context.Context) (model.ImageHubConfig, error)
}

type registryClient interface {
	Ping(context.Context, model.ImageHubConfig) error
	ListRepositories(context.Context, model.ImageHubConfig) ([]string, error)
	ListTags(context.Context, model.ImageHubConfig, string) ([]string, error)
	GetManifest(context.Context, model.ImageHubConfig, string, string) (model.ManifestPayload, error)
	PutManifest(context.Context, model.ImageHubConfig, string, string, string, []byte) error
	DeleteManifest(context.Context, model.ImageHubConfig, string, string) error
	ImportArchive(context.Context, model.ImageHubConfig, string, string, string) error
	ImportArchiveImage(context.Context, model.ImageHubConfig, string, string, string, string) error
	ExportArchive(context.Context, model.ImageHubConfig, string, string, string) error
	ExportArchives(context.Context, model.ImageHubConfig, []model.ImageRef, string, func(int, int)) error
}

type ImageHubService struct {
	clusterReader clusterConfigReader
	registry      registryClient
	taskStore     *exportTaskStore
	importStore   *importTaskStore
	previewStore  *importPreviewStore
}

func NewImageHubService(clusterReader clusterConfigReader, registry registryClient) (*ImageHubService, error) {
	taskDB, err := openTaskDB(defaultTaskDBPath())
	if err != nil {
		return nil, err
	}

	return &ImageHubService{
		clusterReader: clusterReader,
		registry:      registry,
		taskStore:     &exportTaskStore{db: taskDB},
		importStore:   &importTaskStore{db: taskDB},
		previewStore:  &importPreviewStore{db: taskDB},
	}, nil
}

func (s *ImageHubService) GetStatus(ctx context.Context) (model.ImageHubStatusResponse, error) {
	cfg, err := s.clusterReader.GetImageHubConfig(ctx)
	if err != nil {
		return model.ImageHubStatusResponse{}, err
	}
	if err := validateConfig(cfg); err != nil {
		return model.ImageHubStatusResponse{
			Enabled: false,
			Error:   err.Error(),
		}, nil
	}

	resp := model.ImageHubStatusResponse{
		Enabled:   true,
		Domain:    cfg.Domain,
		Username:  cfg.Username,
		Reachable: true,
	}
	if err := s.registry.Ping(ctx, cfg); err != nil {
		resp.Reachable = false
		resp.Error = err.Error()
	}
	return resp, nil
}

func (s *ImageHubService) ListImages(ctx context.Context, req model.ListImagesRequest) (model.ListImagesResponse, error) {
	if req.Page < 1 {
		req.Page = 1
	}
	if req.PageSize <= 0 {
		req.PageSize = 20
	}
	if req.PageSize > 200 {
		return model.ListImagesResponse{}, ErrInvalidPagination
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return model.ListImagesResponse{}, err
	}

	repositories, err := s.registry.ListRepositories(ctx, cfg)
	if err != nil {
		return model.ListImagesResponse{}, err
	}
	sort.Strings(repositories)

	items := make([]model.ImageInfo, 0)
	for _, repository := range repositories {
		if req.Repository != "" && !strings.Contains(repository, req.Repository) {
			continue
		}

		tags, err := s.registry.ListTags(ctx, cfg, repository)
		if err != nil {
			return model.ListImagesResponse{}, err
		}
		sort.Strings(tags)

		for _, tag := range tags {
			if req.Tag != "" && !strings.Contains(tag, req.Tag) {
				continue
			}
			manifest, err := s.registry.GetManifest(ctx, cfg, repository, tag)
			if err != nil {
				return model.ListImagesResponse{}, err
			}
			items = append(items, model.ImageInfo{
				Repository: repository,
				Tag:        tag,
				Digest:     manifest.Digest,
				MediaType:  manifest.MediaType,
				Size:       manifest.Size,
			})
		}
	}

	total := len(items)
	start := (req.Page - 1) * req.PageSize
	if start > total {
		start = total
	}
	end := start + req.PageSize
	if end > total {
		end = total
	}

	return model.ListImagesResponse{
		Items:    items[start:end],
		Total:    total,
		Page:     req.Page,
		PageSize: req.PageSize,
	}, nil
}

func (s *ImageHubService) GetImage(ctx context.Context, repository, tag string) (model.ImageInfo, error) {
	if err := validateRepository(repository); err != nil {
		return model.ImageInfo{}, err
	}
	if err := validateTag(tag); err != nil {
		return model.ImageInfo{}, err
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return model.ImageInfo{}, err
	}

	manifest, err := s.registry.GetManifest(ctx, cfg, repository, tag)
	if err != nil {
		return model.ImageInfo{}, err
	}

	return model.ImageInfo{
		Repository: repository,
		Tag:        tag,
		Digest:     manifest.Digest,
		MediaType:  manifest.MediaType,
		Size:       manifest.Size,
	}, nil
}

func (s *ImageHubService) RetagImage(ctx context.Context, repository string, req model.RetagImageRequest) (model.ImageInfo, error) {
	if err := validateRepository(repository); err != nil {
		return model.ImageInfo{}, err
	}
	if err := validateTag(req.SourceTag); err != nil {
		return model.ImageInfo{}, err
	}
	if err := validateTag(req.TargetTag); err != nil {
		return model.ImageInfo{}, err
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return model.ImageInfo{}, err
	}

	manifest, err := s.registry.GetManifest(ctx, cfg, repository, req.SourceTag)
	if err != nil {
		return model.ImageInfo{}, err
	}
	if err := s.registry.PutManifest(ctx, cfg, repository, req.TargetTag, manifest.MediaType, manifest.Body); err != nil {
		return model.ImageInfo{}, err
	}
	if req.DeleteSource && manifest.Digest != "" {
		if err := s.registry.DeleteManifest(ctx, cfg, repository, manifest.Digest); err != nil {
			return model.ImageInfo{}, err
		}
	}

	return s.GetImage(ctx, repository, req.TargetTag)
}

func (s *ImageHubService) DeleteImage(ctx context.Context, repository, tag string) error {
	if err := validateRepository(repository); err != nil {
		return err
	}
	if err := validateTag(tag); err != nil {
		return err
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return err
	}

	manifest, err := s.registry.GetManifest(ctx, cfg, repository, tag)
	if err != nil {
		return err
	}
	if manifest.Digest == "" {
		return fmt.Errorf("manifest digest missing for %s:%s", repository, tag)
	}
	return s.registry.DeleteManifest(ctx, cfg, repository, manifest.Digest)
}

func (s *ImageHubService) ImportImage(ctx context.Context, req model.ImportImageRequest) (model.ImportImageResponse, error) {
	if err := validateRepository(req.Repository); err != nil {
		return model.ImportImageResponse{}, err
	}
	if err := validateTag(req.Tag); err != nil {
		return model.ImportImageResponse{}, err
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return model.ImportImageResponse{}, err
	}

	sourcePath, cleanupSource, err := writeUploadToTemp(req.File, req.Filename)
	if err != nil {
		return model.ImportImageResponse{}, err
	}
	defer cleanupSource()

	archivePath, cleanupArchive, err := normalizeImportArchive(sourcePath, req.Filename)
	if err != nil {
		return model.ImportImageResponse{}, err
	}
	defer cleanupArchive()

	if err := s.registry.ImportArchive(ctx, cfg, req.Repository, req.Tag, archivePath); err != nil {
		return model.ImportImageResponse{}, err
	}

	return model.ImportImageResponse{
		Message: fmt.Sprintf("imported %s:%s", req.Repository, req.Tag),
	}, nil
}

func (s *ImageHubService) CreateImportTask(ctx context.Context, req model.ImportImageRequest) (model.ImportTask, error) {
	if !ValidateImportFilename(req.Filename) {
		return model.ImportTask{}, ErrInvalidImportArchive
	}

	sourcePath, cleanupSource, err := writeUploadToTemp(req.File, req.Filename)
	if err != nil {
		return model.ImportTask{}, err
	}

	archivePath, cleanupArchive, err := normalizeImportArchive(sourcePath, req.Filename)
	if err != nil {
		cleanupSource()
		return model.ImportTask{}, err
	}
	cleanup := func() {
		cleanupArchive()
		if archivePath != sourcePath {
			cleanupSource()
		}
	}

	entries, err := parseImportTaskEntries(archivePath, req.Filename, s.clusterReader)
	if err != nil {
		cleanup()
		return model.ImportTask{}, err
	}

	now := time.Now().UTC()
	task := model.ImportTask{
		ID:             buildImportTaskID(now),
		Status:         model.ImportTaskStatusQueued,
		Progress:       0,
		CompletedItems: 0,
		TotalItems:     len(entries),
		Filename:       req.Filename,
		CreatedAt:      now,
		UpdatedAt:      now,
		Entries:        entries,
	}
	s.importStore.save(task)

	go s.runImportTask(context.Background(), task.ID, archivePath, cleanup)

	return task, nil
}

func (s *ImageHubService) CreateImportPreview(_ context.Context, req model.ImportImageRequest) (model.ImportPreview, error) {
	if !ValidateImportFilename(req.Filename) {
		return model.ImportPreview{}, ErrInvalidImportArchive
	}

	sourcePath, cleanupSource, err := writeUploadToTemp(req.File, req.Filename)
	if err != nil {
		return model.ImportPreview{}, err
	}

	archivePath, cleanupArchive, err := normalizeImportArchive(sourcePath, req.Filename)
	if err != nil {
		cleanupSource()
		return model.ImportPreview{}, err
	}
	cleanup := func() {
		cleanupArchive()
		if archivePath != sourcePath {
			cleanupSource()
		}
	}

	entries, err := parseImportTaskEntries(archivePath, req.Filename, s.clusterReader)
	if err != nil {
		cleanup()
		return model.ImportPreview{}, err
	}

	cfg, err := s.loadConfig(context.Background())
	if err != nil {
		cleanup()
		return model.ImportPreview{}, err
	}

	now := time.Now().UTC()
	preview := model.ImportPreview{
		ID:        buildImportPreviewID(now),
		Filename:  req.Filename,
		Domain:    cfg.Domain,
		Entries:   entries,
		CreatedAt: now,
		FilePath:  archivePath,
		Cleanup:   cleanup,
	}
	s.previewStore.save(preview)
	return preview, nil
}

func (s *ImageHubService) CreateImportTaskFromPreview(_ context.Context, previewID string) (model.ImportTask, error) {
	preview, ok := s.previewStore.take(previewID)
	if !ok {
		return model.ImportTask{}, ErrImportPreviewNotFound
	}

	now := time.Now().UTC()
	task := model.ImportTask{
		ID:             buildImportTaskID(now),
		Status:         model.ImportTaskStatusQueued,
		Progress:       0,
		CompletedItems: 0,
		TotalItems:     len(preview.Entries),
		Filename:       preview.Filename,
		CreatedAt:      now,
		UpdatedAt:      now,
		Entries:        preview.Entries,
	}
	s.importStore.save(task)

	go s.runImportTask(context.Background(), task.ID, preview.FilePath, preview.Cleanup)

	return task, nil
}

func (s *ImageHubService) GetImportTask(_ context.Context, taskID string) (model.ImportTask, error) {
	task, ok := s.importStore.get(taskID)
	if !ok {
		return model.ImportTask{}, ErrImportTaskNotFound
	}
	return task, nil
}

func (s *ImageHubService) ListImportTasks(context.Context) ([]model.ImportTask, error) {
	return s.importStore.list(), nil
}

func (s *ImageHubService) ExportImage(ctx context.Context, repository, tag string) (model.ExportImageResponse, error) {
	if err := validateRepository(repository); err != nil {
		return model.ExportImageResponse{}, err
	}
	if err := validateTag(tag); err != nil {
		return model.ExportImageResponse{}, err
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return model.ExportImageResponse{}, err
	}

	file, err := os.CreateTemp("", "rainbond-hub-export-*.tar")
	if err != nil {
		return model.ExportImageResponse{}, err
	}
	exportPath := file.Name()
	if err := file.Close(); err != nil {
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}

	if err := s.registry.ExportArchive(ctx, cfg, repository, tag, exportPath); err != nil {
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}

	reader, err := os.Open(exportPath)
	if err != nil {
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}
	stat, err := reader.Stat()
	if err != nil {
		_ = reader.Close()
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}

	return model.ExportImageResponse{
		Filename:      buildArchiveFilename(repository, tag),
		ContentType:   "application/x-tar",
		ContentLength: stat.Size(),
		Body:          reader,
		Cleanup: func() error {
			return os.Remove(exportPath)
		},
	}, nil
}

func (s *ImageHubService) ExportImages(ctx context.Context, items []model.ImageRef) (model.ExportImageResponse, error) {
	if len(items) == 0 {
		return model.ExportImageResponse{}, ErrInvalidExportItems
	}
	for _, item := range items {
		if err := validateRepository(item.Repository); err != nil {
			return model.ExportImageResponse{}, err
		}
		if err := validateTag(item.Tag); err != nil {
			return model.ExportImageResponse{}, err
		}
	}

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		return model.ExportImageResponse{}, err
	}

	file, err := os.CreateTemp("", "rainbond-hub-export-batch-*.tar")
	if err != nil {
		return model.ExportImageResponse{}, err
	}
	exportPath := file.Name()
	if err := file.Close(); err != nil {
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}

	if err := s.registry.ExportArchives(ctx, cfg, items, exportPath, nil); err != nil {
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}

	reader, err := os.Open(exportPath)
	if err != nil {
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}
	stat, err := reader.Stat()
	if err != nil {
		_ = reader.Close()
		_ = os.Remove(exportPath)
		return model.ExportImageResponse{}, err
	}

	return model.ExportImageResponse{
		Filename:      buildBatchArchiveFilename(len(items)),
		ContentType:   "application/x-tar",
		ContentLength: stat.Size(),
		Body:          reader,
		Cleanup: func() error {
			return os.Remove(exportPath)
		},
	}, nil
}

func (s *ImageHubService) CreateExportTask(ctx context.Context, items []model.ImageRef) (model.ExportTask, error) {
	if len(items) == 0 {
		return model.ExportTask{}, ErrInvalidExportItems
	}
	for _, item := range items {
		if err := validateRepository(item.Repository); err != nil {
			return model.ExportTask{}, err
		}
		if err := validateTag(item.Tag); err != nil {
			return model.ExportTask{}, err
		}
	}

	now := time.Now().UTC()
	task := model.ExportTask{
		ID:             buildExportTaskID(now),
		Status:         model.ExportTaskStatusQueued,
		Progress:       0,
		CompletedItems: 0,
		TotalItems:     len(items),
		Filename:       buildBatchArchiveFilename(len(items)),
		CreatedAt:      now,
		UpdatedAt:      now,
	}
	s.taskStore.save(task)

	copied := append([]model.ImageRef(nil), items...)
	go s.runExportTask(context.Background(), task.ID, copied)

	return task, nil
}

func (s *ImageHubService) GetExportTask(_ context.Context, taskID string) (model.ExportTask, error) {
	task, ok := s.taskStore.get(taskID)
	if !ok {
		return model.ExportTask{}, ErrExportTaskNotFound
	}
	return task, nil
}

func (s *ImageHubService) ListExportTasks(context.Context) ([]model.ExportTask, error) {
	return s.taskStore.list(), nil
}

func (s *ImageHubService) DownloadExportTask(_ context.Context, taskID string) (model.ExportImageResponse, error) {
	task, ok := s.taskStore.get(taskID)
	if !ok {
		return model.ExportImageResponse{}, ErrExportTaskNotFound
	}
	if task.Status != model.ExportTaskStatusCompleted || task.FilePath == "" {
		return model.ExportImageResponse{}, ErrExportTaskNotReady
	}

	reader, err := os.Open(task.FilePath)
	if err != nil {
		return model.ExportImageResponse{}, err
	}

	return model.ExportImageResponse{
		Filename:      task.Filename,
		ContentType:   "application/x-tar",
		ContentLength: task.ContentLength,
		Body:          reader,
	}, nil
}

func (s *ImageHubService) runExportTask(ctx context.Context, taskID string, items []model.ImageRef) {
	s.taskStore.update(taskID, func(task *model.ExportTask) {
		task.Status = model.ExportTaskStatusRunning
		task.Progress = 5
		task.UpdatedAt = time.Now().UTC()
	})

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		s.failExportTask(taskID, err)
		return
	}

	file, err := os.CreateTemp("", "rainbond-hub-task-export-*.tar")
	if err != nil {
		s.failExportTask(taskID, err)
		return
	}
	exportPath := file.Name()
	if err := file.Close(); err != nil {
		_ = os.Remove(exportPath)
		s.failExportTask(taskID, err)
		return
	}

	err = s.registry.ExportArchives(ctx, cfg, items, exportPath, func(completed, total int) {
		progress := 10
		if total > 0 {
			progress = 10 + int(float64(completed)/float64(total)*80)
		}
		s.taskStore.update(taskID, func(task *model.ExportTask) {
			task.Status = model.ExportTaskStatusRunning
			task.Progress = progress
			task.CompletedItems = completed
			task.TotalItems = total
			task.UpdatedAt = time.Now().UTC()
		})
	})
	if err != nil {
		_ = os.Remove(exportPath)
		s.failExportTask(taskID, err)
		return
	}

	stat, err := os.Stat(exportPath)
	if err != nil {
		_ = os.Remove(exportPath)
		s.failExportTask(taskID, err)
		return
	}

	s.taskStore.update(taskID, func(task *model.ExportTask) {
		task.Status = model.ExportTaskStatusCompleted
		task.Progress = 100
		task.CompletedItems = len(items)
		task.TotalItems = len(items)
		task.FilePath = exportPath
		task.ContentLength = stat.Size()
		task.UpdatedAt = time.Now().UTC()
	})
}

func (s *ImageHubService) runImportTask(ctx context.Context, taskID, archivePath string, cleanup func()) {
	defer cleanup()

	s.importStore.update(taskID, func(task *model.ImportTask) {
		task.Status = model.ImportTaskStatusRunning
		task.Progress = 5
		task.UpdatedAt = time.Now().UTC()
	})

	cfg, err := s.loadReachableConfig(ctx)
	if err != nil {
		s.failImportTask(taskID, err)
		return
	}

	task, ok := s.importStore.get(taskID)
	if !ok {
		return
	}

	total := len(task.Entries)
	if total == 0 {
		s.failImportTask(taskID, ErrInvalidImportArchive)
		return
	}

	completed := 0
	for index, entry := range task.Entries {
		targetRef, err := parseTargetImageRef(entry.Target)
		if err != nil {
			s.failImportEntry(taskID, index, err)
			s.failImportTask(taskID, err)
			return
		}
		if err := s.registry.ImportArchiveImage(ctx, cfg, archivePath, entry.Source, targetRef.Repository, targetRef.Tag); err != nil {
			s.failImportEntry(taskID, index, err)
			s.failImportTask(taskID, err)
			return
		}
		completed++
		progress := 10 + int(float64(completed)/float64(total)*90)
		s.importStore.update(taskID, func(task *model.ImportTask) {
			task.Status = model.ImportTaskStatusRunning
			task.Progress = progress
			task.CompletedItems = completed
			task.TotalItems = total
			task.Entries[index].Status = "completed"
			task.UpdatedAt = time.Now().UTC()
		})
	}

	s.importStore.update(taskID, func(task *model.ImportTask) {
		task.Status = model.ImportTaskStatusCompleted
		task.Progress = 100
		task.CompletedItems = total
		task.TotalItems = total
		task.UpdatedAt = time.Now().UTC()
	})
}

func (s *ImageHubService) failExportTask(taskID string, err error) {
	s.taskStore.update(taskID, func(task *model.ExportTask) {
		task.Status = model.ExportTaskStatusFailed
		task.Error = err.Error()
		task.UpdatedAt = time.Now().UTC()
	})
}

func (s *ImageHubService) failImportEntry(taskID string, entryIndex int, err error) {
	s.importStore.update(taskID, func(task *model.ImportTask) {
		if entryIndex >= 0 && entryIndex < len(task.Entries) {
			task.Entries[entryIndex].Status = "failed"
			task.Entries[entryIndex].Error = err.Error()
		}
		task.UpdatedAt = time.Now().UTC()
	})
}

func (s *ImageHubService) failImportTask(taskID string, err error) {
	s.importStore.update(taskID, func(task *model.ImportTask) {
		task.Status = model.ImportTaskStatusFailed
		task.Error = err.Error()
		task.UpdatedAt = time.Now().UTC()
	})
}

func validateConfig(cfg model.ImageHubConfig) error {
	if strings.TrimSpace(cfg.Domain) == "" {
		return ErrImageHubNotConfigured
	}
	if strings.TrimSpace(cfg.Username) == "" || strings.TrimSpace(cfg.Password) == "" {
		return ErrImageHubNotConfigured
	}
	return nil
}

func (s *ImageHubService) loadConfig(ctx context.Context) (model.ImageHubConfig, error) {
	cfg, err := s.clusterReader.GetImageHubConfig(ctx)
	if err != nil {
		return model.ImageHubConfig{}, err
	}
	if err := validateConfig(cfg); err != nil {
		return model.ImageHubConfig{}, err
	}
	return cfg, nil
}

func (s *ImageHubService) loadReachableConfig(ctx context.Context) (model.ImageHubConfig, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return model.ImageHubConfig{}, err
	}
	if err := s.registry.Ping(ctx, cfg); err != nil {
		return model.ImageHubConfig{}, fmt.Errorf("%w: %v", ErrImageHubUnreachable, err)
	}
	return cfg, nil
}

func ValidateImportFilename(filename string) bool {
	lower := strings.ToLower(strings.TrimSpace(filename))
	switch filepath.Ext(lower) {
	case ".tar", ".gz":
		return strings.HasSuffix(lower, ".tar") || strings.HasSuffix(lower, ".tar.gz") || strings.HasSuffix(lower, ".tgz")
	default:
		return strings.HasSuffix(lower, ".tgz")
	}
}

func buildArchiveFilename(repository, tag string) string {
	replacer := strings.NewReplacer("/", "-", ":", "-", "\\", "-", " ", "-")
	return replacer.Replace(fmt.Sprintf("%s-%s.tar", repository, tag))
}

func buildBatchArchiveFilename(count int) string {
	return fmt.Sprintf("rainbond-hub-export-%d-images.tar", count)
}

func buildExportTaskID(now time.Time) string {
	return fmt.Sprintf("export-%d", now.UnixNano())
}

func buildImportTaskID(now time.Time) string {
	return fmt.Sprintf("import-%d", now.UnixNano())
}

func buildImportPreviewID(now time.Time) string {
	return fmt.Sprintf("preview-%d", now.UnixNano())
}

func writeUploadToTemp(source io.Reader, filename string) (string, func(), error) {
	file, err := os.CreateTemp("", "rainbond-hub-import-*"+filepath.Ext(filename))
	if err != nil {
		return "", nil, err
	}
	defer file.Close()

	if _, err := io.Copy(file, source); err != nil {
		_ = os.Remove(file.Name())
		return "", nil, err
	}

	return file.Name(), func() {
		_ = os.Remove(file.Name())
	}, nil
}

func normalizeImportArchive(path, filename string) (string, func(), error) {
	lower := strings.ToLower(strings.TrimSpace(filename))
	if !(strings.HasSuffix(lower, ".tar.gz") || strings.HasSuffix(lower, ".tgz")) {
		return path, func() {}, nil
	}

	src, err := os.Open(path)
	if err != nil {
		return "", nil, err
	}
	defer src.Close()

	gzipReader, err := gzip.NewReader(src)
	if err != nil {
		return "", nil, err
	}
	defer gzipReader.Close()

	dst, err := os.CreateTemp("", "rainbond-hub-import-normalized-*.tar")
	if err != nil {
		return "", nil, err
	}
	defer dst.Close()

	if _, err := io.Copy(dst, gzipReader); err != nil {
		_ = os.Remove(dst.Name())
		return "", nil, err
	}

	return dst.Name(), func() {
		_ = os.Remove(dst.Name())
	}, nil
}

func validateRepository(repository string) error {
	if !repositoryPattern.MatchString(repository) {
		return ErrInvalidRepository
	}
	return nil
}

func validateTag(tag string) error {
	if !tagPattern.MatchString(tag) {
		return ErrInvalidTag
	}
	return nil
}

func parseImportTaskEntries(archivePath, filename string, clusterReader clusterConfigReader) ([]model.ImportTaskEntry, error) {
	opener := func() (io.ReadCloser, error) {
		return os.Open(archivePath)
	}
	manifest, err := tarball.LoadManifest(opener)
	if err != nil {
		return nil, err
	}

	cfg, err := clusterReader.GetImageHubConfig(context.Background())
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(cfg.Domain) == "" {
		return nil, ErrImageHubNotConfigured
	}

	seen := make(map[string]struct{})
	entries := make([]model.ImportTaskEntry, 0)
	for _, descriptor := range manifest {
		for _, repoTag := range descriptor.RepoTags {
			targetRef, err := rewriteImportedImageRef(repoTag, cfg.Domain)
			if err != nil {
				return nil, err
			}
			target := formatImageRef(cfg.Domain, targetRef)
			key := repoTag + "->" + target
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			entries = append(entries, model.ImportTaskEntry{
				Source: repoTag,
				Target: target,
				Status: "queued",
			})
		}
	}

	if len(entries) == 0 {
		return nil, ErrInvalidImportArchive
	}
	return entries, nil
}

func rewriteImportedImageRef(source, domain string) (model.ImageRef, error) {
	repository, tag, err := splitImageRef(source)
	if err != nil {
		return model.ImageRef{}, err
	}
	repository = rewriteImportRepository(repository)
	ref := model.ImageRef{
		Repository: repository,
		Tag:        tag,
	}
	if err := validateRepository(ref.Repository); err != nil {
		return model.ImageRef{}, err
	}
	if err := validateTag(ref.Tag); err != nil {
		return model.ImageRef{}, err
	}
	return ref, nil
}

func splitImageRef(source string) (string, string, error) {
	raw := strings.TrimSpace(source)
	if raw == "" {
		return "", "", ErrInvalidImportArchive
	}
	lastSlash := strings.LastIndex(raw, "/")
	lastColon := strings.LastIndex(raw, ":")

	repository := raw
	tag := "latest"
	if lastColon > lastSlash {
		repository = raw[:lastColon]
		tag = raw[lastColon+1:]
	}
	if strings.TrimSpace(repository) == "" {
		return "", "", ErrInvalidImportArchive
	}
	return repository, tag, nil
}

func rewriteImportRepository(repository string) string {
	parts := strings.Split(repository, "/")
	if len(parts) == 0 {
		return repository
	}
	if looksLikeRegistryHost(parts[0]) {
		return strings.Join(parts[1:], "/")
	}
	if len(parts) >= 3 && isKnownImportRegistryAlias(parts[0]) {
		return strings.Join(parts[1:], "/")
	}
	return repository
}

func looksLikeRegistryHost(segment string) bool {
	return strings.Contains(segment, ".") || strings.Contains(segment, ":") || segment == "localhost"
}

func isKnownImportRegistryAlias(segment string) bool {
	switch segment {
	case "aliyun", "dockerhub", "harbor", "quay", "ghcr", "gcr", "ecr", "acr", "tcr", "huawei", "goodrain":
		return true
	default:
		return false
	}
}

func parseTargetImageRef(target string) (model.ImageRef, error) {
	source := target
	if idx := strings.Index(source, "/"); idx >= 0 {
		source = source[idx+1:]
	}
	return rewriteImportedImageRef(source, "")
}

func formatImageRef(domain string, ref model.ImageRef) string {
	return fmt.Sprintf("%s/%s:%s", strings.TrimRight(domain, "/"), ref.Repository, ref.Tag)
}
