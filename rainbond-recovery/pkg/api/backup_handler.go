package api

import (
	"archive/tar"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/goodrain/rainbond-recovery/pkg/dao"
	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/event"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// BackupHandler 备份管理处理器
type BackupHandler struct {
	backupDao      dao.BackupDao
	storageDao     dao.S3StorageDao
	uploadDir      string
	dbManager      interface{} // db.Manager interface to avoid circular dependency
	kubeconfigPath string
	encryptionKey  []byte
}

// BackupHandlerConfig BackupHandler配置
type BackupHandlerConfig struct {
	BackupDao      dao.BackupDao
	StorageDao     dao.S3StorageDao
	UploadDir      string
	DBManager      interface{} // db.Manager
	KubeconfigPath string
	EncryptionKey  []byte
}

// NewBackupHandler 创建BackupHandler
func NewBackupHandler(config BackupHandlerConfig) *BackupHandler {
	// 确保上传目录存在
	if err := os.MkdirAll(config.UploadDir, 0755); err != nil {
		logrus.Errorf("Failed to create upload directory: %v", err)
	}
	return &BackupHandler{
		backupDao:      config.BackupDao,
		storageDao:     config.StorageDao,
		uploadDir:      config.UploadDir,
		dbManager:      config.DBManager,
		kubeconfigPath: config.KubeconfigPath,
		encryptionKey:  config.EncryptionKey,
	}
}

// CreateBackup 创建备份任务
// @Summary 创建备份任务（异步）
// @Tags Backup
// @Accept json
// @Produce json
// @Param request body CreateBackupRequest true "创建备份请求"
// @Success 200 {object} Response
// @Router /api/backups [post]
func (h *BackupHandler) CreateBackup(c *gin.Context) {
	var req CreateBackupRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid request: " + err.Error(),
		})
		return
	}

	// 验证StorageID存在
	storage, err := h.storageDao.GetByStorageID(req.StorageID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusBadRequest, Response{
				Code:    400,
				Message: "Storage not found",
			})
			return
		}
		logrus.Errorf("Failed to get storage: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get storage: " + err.Error(),
		})
		return
	}

	if !storage.Enabled {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Storage is disabled",
		})
		return
	}

	// 通过 API 创建的都是手动备份
	backupType := "manual"

	// 动态创建 BackupService 并执行备份
	// 不在这里创建备份记录，让 BackupService 创建并执行
	backupResp, err := h.createAndExecuteBackup(req.BackupName, backupType, req.StorageID, req.RegionID, storage)
	if err != nil {
		logrus.Errorf("Failed to start backup: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to start backup: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Backup task created and started successfully",
		Data: map[string]interface{}{
			"backup_id": backupResp.BackupID,
			"status":    backupResp.Status,
			"message":   backupResp.Message,
		},
	})
}

// UploadBackup 上传备份文件
// @Summary 上传备份文件
// @Tags Backup
// @Accept multipart/form-data
// @Produce json
// @Param file formData file true "备份文件"
// @Success 200 {object} Response
// @Router /api/backups/upload [post]
func (h *BackupHandler) UploadBackup(c *gin.Context) {
	file, err := c.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "No file uploaded: " + err.Error(),
		})
		return
	}

	// 验证文件扩展名
	ext := filepath.Ext(file.Filename)
	if ext != ".tar" && ext != ".gz" && ext != ".tgz" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid file type, only .tar, .gz, .tgz are allowed",
		})
		return
	}

	// 生成唯一的备份ID和文件名
	backupID := uuid.New().String()[:32]
	filename := fmt.Sprintf("%s%s", backupID, ext)
	localPath := filepath.Join(h.uploadDir, filename)

	// 保存文件
	if err := c.SaveUploadedFile(file, localPath); err != nil {
		logrus.Errorf("Failed to save uploaded file: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to save file: " + err.Error(),
		})
		return
	}

	// 创建备份记录
	now := time.Now()
	backup := &models.Backup{
		BackupID:   backupID,
		BackupName: file.Filename,
		BackupType: "upload",
		SourceType: "upload",
		Status:     "completed",
		LocalPath:  localPath,
		BackupSize: file.Size,
		StartTime:  &now,
		EndTime:    &now,
	}

	if err := h.backupDao.Create(backup); err != nil {
		logrus.Errorf("Failed to create backup record: %v", err)
		// 删除已上传的文件
		os.Remove(localPath)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to create backup record: " + err.Error(),
		})
		return
	}

	// 解析manifest文件并更新备份记录
	logrus.Infof("[Upload] Starting to parse manifest from: %s", localPath)
	if manifest, err := h.parseManifest(localPath); err == nil {
		logrus.Infof("[Upload] Manifest parsed successfully, extracting fields...")

		// 更新备份记录的元数据
		// 支持 int 和 float64 两种类型
		backup.TenantCount = h.getIntFromManifest(manifest, "tenant_count")
		backup.UserCount = h.getIntFromManifest(manifest, "user_count")
		backup.AppCount = h.getIntFromManifest(manifest, "app_count")
		// manifest中使用的是 service_count 而不是 component_count
		backup.ComponentCount = h.getIntFromManifest(manifest, "service_count")
		backup.PVCount = h.getIntFromManifest(manifest, "pv_count")
		backup.PVCCount = h.getIntFromManifest(manifest, "pvc_count")

		logrus.Infof("[Upload] Backup before update: TenantCount=%d, UserCount=%d, AppCount=%d, ComponentCount=%d, PVCount=%d, PVCCount=%d",
			backup.TenantCount, backup.UserCount, backup.AppCount, backup.ComponentCount,
			backup.PVCount, backup.PVCCount)

		// 更新数据库记录
		if err := h.backupDao.Update(backup); err != nil {
			logrus.Warnf("[Upload] Failed to update backup with manifest data: %v", err)
		} else {
			logrus.Infof("[Upload] Successfully parsed and updated manifest for backup: %s", backupID)
		}
	} else {
		logrus.Warnf("[Upload] Failed to parse manifest from backup file: %v", err)
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "File uploaded successfully",
		Data:    h.toResponse(backup),
	})
}

// ListBackups 列表查询备份（自动过滤掉 backup_type=upload 的记录）
// @Summary 列表查询备份
// @Tags Backup
// @Produce json
// @Param storage_id query string false "存储ID"
// @Param backup_type query string false "备份类型(manual/scheduled)"
// @Param status query string false "状态(pending/running/completed/failed/cancelled)"
// @Param offset query int false "偏移量"
// @Param limit query int false "每页数量"
// @Success 200 {object} Response
// @Router /api/backups [get]
func (h *BackupHandler) ListBackups(c *gin.Context) {
	storageID := c.Query("storage_id")
	backupType := c.Query("backup_type")
	status := c.Query("status")
	offset, _ := strconv.Atoi(c.DefaultQuery("offset", "0"))
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "20"))

	var backups []*models.Backup
	var err error

	// 构建过滤条件
	filters := make(map[string]interface{})
	if storageID != "" {
		filters["storage_id"] = storageID
	}
	if backupType != "" {
		filters["backup_type"] = backupType
	}
	if status != "" {
		filters["status"] = status
	}

	// 使用 ListWithFilters（会自动排除 backup_type = "upload"）
	backups, err = h.backupDao.ListWithFilters(filters, offset, limit)

	if err != nil {
		logrus.Errorf("Failed to list backups: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to list backups: " + err.Error(),
		})
		return
	}

	responses := make([]*BackupResponse, 0, len(backups))
	for _, backup := range backups {
		responses = append(responses, h.toResponse(backup))
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    responses,
	})
}

// GetBackup 获取备份详情
// @Summary 获取备份详情
// @Tags Backup
// @Produce json
// @Param id path int true "Backup ID"
// @Success 200 {object} Response
// @Router /api/backups/{id} [get]
func (h *BackupHandler) GetBackup(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid backup ID",
		})
		return
	}

	backup, err := h.backupDao.GetByID(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Backup not found",
			})
			return
		}
		logrus.Errorf("Failed to get backup: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get backup: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    h.toResponse(backup),
	})
}

// GetBackupLogs 获取备份日志
// @Summary 获取备份日志
// @Tags Backup
// @Produce json
// @Param id path int true "Backup ID"
// @Success 200 {object} Response
// @Router /api/backups/{id}/logs [get]
func (h *BackupHandler) GetBackupLogs(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid backup ID",
		})
		return
	}

	backup, err := h.backupDao.GetByID(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Backup not found",
			})
			return
		}
		logrus.Errorf("Failed to get backup: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get backup: " + err.Error(),
		})
		return
	}

	// upload类型无日志
	if backup.SourceType == "upload" {
		c.JSON(http.StatusOK, Response{
			Code:    200,
			Message: "Upload backups have no logs",
			Data:    []interface{}{},
		})
		return
	}

	// 从事件日志系统获取日志
	if backup.EventID == "" {
		c.JSON(http.StatusOK, Response{
			Code:    200,
			Message: "No event ID available",
			Data:    []interface{}{},
		})
		return
	}

	loggerManager := event.GetLoggerManager()
	logger := loggerManager.GetLogger(backup.EventID)
	if logger == nil {
		c.JSON(http.StatusOK, Response{
			Code:    200,
			Message: "No logs available",
			Data:    []interface{}{},
		})
		return
	}

	logs := logger.GetLogs()

	// 格式化日志为友好的显示格式
	formattedLogs := h.formatBackupLogs(logs)

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    formattedLogs,
	})
}

// FormattedLogEntry 格式化的日志条目
type FormattedLogEntry struct {
	Time    string `json:"time"`    // 格式化的时间 [HH:MM:SS]
	Level   string `json:"level"`   // 大写的日志级别 [INFO], [WARN], [ERROR]
	Message string `json:"message"` // 日志消息
}

// formatBackupLogs 格式化备份日志为友好的显示格式
func (h *BackupHandler) formatBackupLogs(logs []*event.LogEntry) []FormattedLogEntry {
	formatted := make([]FormattedLogEntry, 0, len(logs))

	for _, log := range logs {
		// 格式化时间为 [HH:MM:SS]
		timeStr := log.Timestamp.Format("15:04:05")

		// 格式化日志级别为大写
		var levelStr string
		switch log.Level {
		case "info":
			levelStr = "INFO"
		case "error":
			levelStr = "ERROR"
		case "warning", "warn":
			levelStr = "WARN"
		case "debug":
			levelStr = "DEBUG"
		default:
			levelStr = "INFO"
		}

		formatted = append(formatted, FormattedLogEntry{
			Time:    timeStr,
			Level:   levelStr,
			Message: log.Message,
		})
	}

	return formatted
}

// DownloadBackup 下载备份文件
// @Summary 下载备份文件
// @Tags Backup
// @Produce application/octet-stream
// @Param id path int true "Backup ID"
// @Success 200 {file} binary
// @Router /api/backups/{id}/download [get]
func (h *BackupHandler) DownloadBackup(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid backup ID",
		})
		return
	}

	backup, err := h.backupDao.GetByID(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Backup not found",
			})
			return
		}
		logrus.Errorf("Failed to get backup: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get backup: " + err.Error(),
		})
		return
	}

	// 根据备份来源类型处理下载
	switch backup.SourceType {
	case "upload":
		// 本地上传的备份，直接从本地路径下载
		if backup.LocalPath == "" {
			c.JSON(http.StatusBadRequest, Response{
				Code:    400,
				Message: "Backup local path is empty",
			})
			return
		}

		// 检查文件是否存在
		if _, err := os.Stat(backup.LocalPath); os.IsNotExist(err) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Backup file not found",
			})
			return
		}

		// 设置下载响应头
		c.Header("Content-Description", "File Transfer")
		c.Header("Content-Transfer-Encoding", "binary")
		c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%s.tar.gz", backup.BackupName))
		c.Header("Content-Type", "application/gzip")

		// 发送文件
		c.File(backup.LocalPath)

	case "s3":
		// S3 备份，从 S3 下载
		if backup.StorageID == "" || backup.S3Path == "" {
			c.JSON(http.StatusBadRequest, Response{
				Code:    400,
				Message: "Backup storage info is incomplete",
			})
			return
		}

		// 获取存储配置
		s3Storage, err := h.storageDao.GetByStorageID(backup.StorageID)
		if err != nil {
			logrus.Errorf("Failed to get storage config: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Failed to get storage config: " + err.Error(),
			})
			return
		}

		// 创建 S3 客户端
		s3Client, err := h.createS3Client(s3Storage)
		if err != nil {
			logrus.Errorf("Failed to create S3 client: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Failed to create S3 client: " + err.Error(),
			})
			return
		}

		// 从 S3 获取文件流（流式传输，节省内存）
		reader, contentLength, err := s3Client.GetObjectStream(backup.S3Path)
		if err != nil {
			logrus.Errorf("Failed to download from S3: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Failed to download from S3: " + err.Error(),
			})
			return
		}
		defer reader.Close()

		// 设置下载响应头
		c.Header("Content-Description", "File Transfer")
		c.Header("Content-Transfer-Encoding", "binary")
		c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%s.tar.gz", backup.BackupName))
		c.Header("Content-Type", "application/gzip")
		if contentLength > 0 {
			c.Header("Content-Length", strconv.FormatInt(contentLength, 10))
		}

		// 流式传输文件内容（避免占用大量内存）
		c.Status(http.StatusOK)
		io.Copy(c.Writer, reader)

	default:
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: fmt.Sprintf("Unsupported backup source type: %s", backup.SourceType),
		})
	}
}

// DeleteBackup 删除备份
// @Summary 删除备份
// @Tags Backup
// @Produce json
// @Param id path int true "Backup ID"
// @Success 200 {object} Response
// @Router /api/backups/{id} [delete]
func (h *BackupHandler) DeleteBackup(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid backup ID",
		})
		return
	}

	backup, err := h.backupDao.GetByID(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Backup not found",
			})
			return
		}
		logrus.Errorf("Failed to get backup: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get backup: " + err.Error(),
		})
		return
	}

	// 删除本地文件（如果存在）
	if backup.SourceType == "upload" && backup.LocalPath != "" {
		if err := os.Remove(backup.LocalPath); err != nil && !os.IsNotExist(err) {
			logrus.Warnf("Failed to delete local file: %v", err)
		}
	}

	// 如果是S3备份，需要更新S3索引文件
	if backup.SourceType == "s3" && backup.StorageID != "" {
		storageConfig, err := h.storageDao.GetByStorageID(backup.StorageID)
		if err != nil {
			logrus.Warnf("Failed to get storage config for index update: %v", err)
		} else {
			// 创建S3客户端
			s3Client, err := h.createS3Client(storageConfig)
			if err != nil {
				logrus.Warnf("Failed to create S3 client for index update: %v", err)
			} else {
				// 从索引中移除备份记录
				if err := s3Client.RemoveFromBackupIndex(backup.BackupID); err != nil {
					logrus.Warnf("Failed to remove backup from S3 index: %v", err)
				} else {
					logrus.Infof("Successfully removed backup %s from S3 index", backup.BackupID)
				}
			}
		}
	}

	// 删除数据库记录
	if err := h.backupDao.Delete(uint(id)); err != nil {
		logrus.Errorf("Failed to delete backup: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to delete backup: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Backup deleted successfully",
	})
}

// RebuildIndex 重建S3索引文件
// @Summary 重建S3索引文件
// @Tags Backup
// @Produce json
// @Param id path int true "Storage ID"
// @Success 200 {object} Response
// @Router /api/storages/{id}/rebuild-index [post]
func (h *BackupHandler) RebuildIndex(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid storage ID",
		})
		return
	}

	storageConfig, err := h.storageDao.GetByID(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Storage not found",
			})
			return
		}
		logrus.Errorf("Failed to get storage: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get storage: " + err.Error(),
		})
		return
	}

	// 创建S3客户端
	s3Client, err := h.createS3Client(storageConfig)
	if err != nil {
		logrus.Errorf("Failed to create S3 client: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to create S3 client: " + err.Error(),
		})
		return
	}

	// 重建索引（扫描backups/目录）
	logrus.Infof("Rebuilding index for storage: %s", storageConfig.StorageName)
	if err := s3Client.RebuildBackupIndex("backups/"); err != nil {
		logrus.Errorf("Failed to rebuild backup index: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to rebuild backup index: " + err.Error(),
		})
		return
	}

	logrus.Infof("Successfully rebuilt index for storage: %s", storageConfig.StorageName)
	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Index rebuilt successfully",
		Data: map[string]interface{}{
			"storage_id":   storageConfig.StorageID,
			"storage_name": storageConfig.StorageName,
		},
	})
}

// getIntFromManifest 从manifest中提取int值，支持多种数字类型
func (h *BackupHandler) getIntFromManifest(manifest map[string]interface{}, key string) int {
	value, ok := manifest[key]
	if !ok {
		logrus.Debugf("[Manifest] Field '%s' not found in manifest", key)
		return 0
	}

	// 支持多种数字类型
	var result int
	switch v := value.(type) {
	case int:
		result = v
		logrus.Infof("[Manifest] Field '%s' = %d (type: int)", key, result)
	case int64:
		result = int(v)
		logrus.Infof("[Manifest] Field '%s' = %d (type: int64)", key, result)
	case float64:
		result = int(v)
		logrus.Infof("[Manifest] Field '%s' = %d (type: float64)", key, result)
	case float32:
		result = int(v)
		logrus.Infof("[Manifest] Field '%s' = %d (type: float32)", key, result)
	default:
		logrus.Warnf("[Manifest] Unexpected type for field '%s': %T (value: %v)", key, v, v)
		return 0
	}
	return result
}

// parseManifest 从tar.gz文件中解析manifest.json
func (h *BackupHandler) parseManifest(tarGzPath string) (map[string]interface{}, error) {
	// 打开tar.gz文件
	file, err := os.Open(tarGzPath)
	if err != nil {
		return nil, fmt.Errorf("failed to open tar.gz file: %w", err)
	}
	defer file.Close()

	// 创建gzip reader
	gzReader, err := gzip.NewReader(file)
	if err != nil {
		return nil, fmt.Errorf("failed to create gzip reader: %w", err)
	}
	defer gzReader.Close()

	// 创建tar reader
	tarReader := tar.NewReader(gzReader)

	// 查找manifest.json文件
	for {
		header, err := tarReader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("failed to read tar header: %w", err)
		}

		// 检查是否是manifest.json文件（可能在根目录或子目录中）
		if filepath.Base(header.Name) == "manifest.json" {
			// 读取文件内容
			manifestData, err := io.ReadAll(tarReader)
			if err != nil {
				return nil, fmt.Errorf("failed to read manifest.json: %w", err)
			}

			logrus.Infof("[Manifest] Found manifest.json, size: %d bytes", len(manifestData))
			logrus.Infof("[Manifest] Raw content: %s", string(manifestData))

			// 解析JSON
			var manifest map[string]interface{}
			if err := json.Unmarshal(manifestData, &manifest); err != nil {
				return nil, fmt.Errorf("failed to parse manifest.json: %w", err)
			}

			logrus.Infof("[Manifest] Successfully parsed manifest.json from %s", tarGzPath)
			logrus.Infof("[Manifest] Parsed fields: %+v", manifest)
			return manifest, nil
		}
	}

	return nil, errors.New("manifest.json not found in tar.gz file")
}

// decrypt 解密密文
func (h *BackupHandler) decrypt(ciphertext string) (string, error) {
	// 使用固定的加密密钥（应从环境变量或配置文件读取）
	key := []byte("rainbond-disaster-backup-key-32b") // 32字节密钥用于AES-256

	data, err := base64.StdEncoding.DecodeString(ciphertext)
	if err != nil {
		return "", err
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}

	nonceSize := gcm.NonceSize()
	if len(data) < nonceSize {
		return "", errors.New("ciphertext too short")
	}

	nonce, ciphertext := data[:nonceSize], string(data[nonceSize:])
	plaintext, err := gcm.Open(nil, nonce, []byte(ciphertext), nil)
	if err != nil {
		return "", err
	}

	return string(plaintext), nil
}

// toResponse 转换为响应结构
func (h *BackupHandler) toResponse(backup *models.Backup) *BackupResponse {
	return &BackupResponse{
		ID:               backup.ID,
		BackupID:         backup.BackupID,
		BackupName:       backup.BackupName,
		BackupType:       backup.BackupType,
		SourceType:       backup.SourceType,
		Status:           backup.Status,
		StorageID:        backup.StorageID,
		RegionID:         backup.RegionID,
		S3Path:           backup.S3Path,
		LocalPath:        backup.LocalPath,
		BackupSize:       backup.BackupSize,
		TenantCount:      backup.TenantCount,
		UserCount:        backup.UserCount,
		AppCount:         backup.AppCount,
		ComponentCount:   backup.ComponentCount,
		PVCount:          backup.PVCount,
		PVCCount:         backup.PVCCount,
		EventID:          backup.EventID,
		ErrorMessage:     backup.ErrorMessage,
		StartTime:        backup.StartTime,
		EndTime:          backup.EndTime,
		CreatedAt:        backup.CreatedAt,
		UpdatedAt:        backup.UpdatedAt,
	}
}

// createAndExecuteBackup 创建并执行备份任务
func (h *BackupHandler) createAndExecuteBackup(backupName, backupType, storageID, regionID string, s3Storage *models.S3Storage) (*service.CreateBackupResponse, error) {
	// 1. 创建S3客户端
	s3Client, err := h.createS3Client(s3Storage)
	if err != nil {
		return nil, fmt.Errorf("failed to create S3 client: %w", err)
	}

	// 2. 检查 dbManager 是否可用
	if h.dbManager == nil {
		return nil, fmt.Errorf("DBManager not initialized")
	}

	// 类型断言 dbManager 为 *db.Manager
	dbManager, ok := h.dbManager.(*db.Manager)
	if !ok {
		return nil, fmt.Errorf("invalid DBManager type")
	}

	// 3. 创建 BackupService 实例
	backupService := service.NewBackupService(service.BackupServiceConfig{
		DBManager:      dbManager,
		S3Client:       s3Client,
		WorkDir:        filepath.Join(h.uploadDir, "..", "work"), // /data/backups/work
		StorageID:      storageID,
		KubeconfigPath: h.kubeconfigPath,
	})

	// 4. 执行备份（BackupService 会创建记录并异步执行）
	backupReq := &service.CreateBackupRequest{
		BackupName: backupName,
		BackupType: backupType,
		// RegionID 已废弃,现在是全量备份
	}

	return backupService.CreateBackup(backupReq)
}

// createS3Client 动态创建S3客户端
func (h *BackupHandler) createS3Client(s3Storage *models.S3Storage) (*storage.S3Client, error) {
	// 解密SecretKey
	secretKey, err := h.decryptSecretKey(s3Storage.SecretKey)
	if err != nil {
		return nil, fmt.Errorf("failed to decrypt secret key: %w", err)
	}

	// 设置默认region
	region := s3Storage.Region
	if region == "" {
		region = "us-east-1"
	}

	// 创建S3客户端
	return storage.NewS3Client(storage.S3Config{
		Endpoint:  s3Storage.Endpoint,
		Bucket:    s3Storage.Bucket,
		AccessKey: s3Storage.AccessKey,
		SecretKey: secretKey,
		Region:    region,
	})
}

// decryptSecretKey 解密密钥
func (h *BackupHandler) decryptSecretKey(encryptedKey string) (string, error) {
	// 如果加密密钥为空，直接返回（假设是明文）
	if len(h.encryptionKey) == 0 {
		return encryptedKey, nil
	}

	// Base64解码
	ciphertext, err := base64.StdEncoding.DecodeString(encryptedKey)
	if err != nil {
		// 如果解码失败，可能是明文，直接返回
		return encryptedKey, nil
	}

	// AES-GCM解密
	block, err := aes.NewCipher(h.encryptionKey)
	if err != nil {
		return "", err
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}

	nonceSize := gcm.NonceSize()
	if len(ciphertext) < nonceSize {
		return "", fmt.Errorf("ciphertext too short")
	}

	nonce, ciphertext := ciphertext[:nonceSize], ciphertext[nonceSize:]
	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		// 解密失败，可能是明文，直接返回
		return encryptedKey, nil
	}

	return string(plaintext), nil
}

// SetupBackupRoutes 设置备份相关路由
func SetupBackupRoutes(router *gin.RouterGroup, handler *BackupHandler) {
	backups := router.Group("/backups")
	{
		backups.POST("", handler.CreateBackup)
		backups.POST("/upload", handler.UploadBackup)
		backups.GET("", handler.ListBackups)
		backups.GET("/:id", handler.GetBackup)
		backups.GET("/:id/logs", handler.GetBackupLogs)
		backups.GET("/:id/download", handler.DownloadBackup)
		backups.DELETE("/:id", handler.DeleteBackup)
	}

	// 存储相关路由（rebuild-index）
	storages := router.Group("/storages")
	{
		storages.POST("/:id/rebuild-index", handler.RebuildIndex)
	}
}
