package api

import (
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/goodrain/rainbond-recovery/pkg/dao"
	"github.com/goodrain/rainbond-recovery/pkg/event"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// RestoreHandler 恢复管理处理器
type RestoreHandler struct {
	restoreDao     dao.RestoreTaskDao
	backupDao      dao.BackupDao
	storageDao     dao.S3StorageDao
	restoreService *service.RestoreService
	encryptionKey  []byte
}

// RestoreHandlerConfig RestoreHandler配置
type RestoreHandlerConfig struct {
	RestoreDao     dao.RestoreTaskDao
	BackupDao      dao.BackupDao
	StorageDao     dao.S3StorageDao
	RestoreService *service.RestoreService
	EncryptionKey  []byte
}

// NewRestoreHandler 创建RestoreHandler
func NewRestoreHandler(config RestoreHandlerConfig) *RestoreHandler {
	return &RestoreHandler{
		restoreDao:     config.RestoreDao,
		backupDao:      config.BackupDao,
		storageDao:     config.StorageDao,
		restoreService: config.RestoreService,
		encryptionKey:  config.EncryptionKey,
	}
}

// CreateRestore 创建恢复任务
// @Summary 创建恢复任务（异步，全量）
// @Tags Restore
// @Accept json
// @Produce json
// @Param request body CreateRestoreRequest true "创建恢复任务请求"
// @Success 200 {object} Response
// @Router /api/restores [post]
func (h *RestoreHandler) CreateRestore(c *gin.Context) {
	var req CreateRestoreRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid request: " + err.Error(),
		})
		return
	}

	// 验证备份记录存在
	backup, err := h.backupDao.GetByBackupID(req.BackupID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusBadRequest, Response{
				Code:    400,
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

	// 验证备份状态为completed
	if backup.Status != "completed" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Backup status is not completed, cannot restore",
		})
		return
	}

	// 创建恢复任务
	now := time.Now()
	restoreID := uuid.New().String()[:32]
	restoreTask := &models.RestoreTask{
		RestoreID:      restoreID,
		BackupID:       req.BackupID,
		Status:         "pending",
		TargetRegionID: req.TargetRegionID,
		EventID:        restoreID,
		StartTime:      &now,
	}

	if err := h.restoreDao.Create(restoreTask); err != nil {
		logrus.Errorf("Failed to create restore task: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to create restore task: " + err.Error(),
		})
		return
	}

	// 记录事件
	logger := event.GetLoggerManager().GetLogger(restoreTask.RestoreID)
	logger.Info("create", "恢复任务创建成功", nil)
	logger.Info("info", fmt.Sprintf("恢复ID: %s", restoreTask.RestoreID), nil)
	logger.Info("info", fmt.Sprintf("备份ID: %s", restoreTask.BackupID), nil)
	logger.Info("info", fmt.Sprintf("备份名称: %s", backup.BackupName), nil)
	logger.Info("info", fmt.Sprintf("备份类型: %s", backup.BackupType), nil)
	logger.Info("info", fmt.Sprintf("备份大小: %d 字节 (%.2f MB)", backup.BackupSize, float64(backup.BackupSize)/1024/1024), nil)

	// 记录备份资源统计
	logger.Info("stats", "备份内容:", nil)
	logger.Info("stats", fmt.Sprintf("  - 租户数量: %d", backup.TenantCount), nil)
	logger.Info("stats", fmt.Sprintf("  - 应用数量: %d", backup.AppCount), nil)
	logger.Info("stats", fmt.Sprintf("  - 组件数量: %d", backup.ComponentCount), nil)
	logger.Info("stats", fmt.Sprintf("  - 持久卷数量: %d", backup.PVCount), nil)
	logger.Info("stats", fmt.Sprintf("  - 持久卷声明数量: %d", backup.PVCCount), nil)

	// 记录恢复目标信息
	if req.TargetRegionID != "" {
		logger.Info("config", fmt.Sprintf("目标集群ID: %s", req.TargetRegionID), nil)
	}

	// 记录恢复计划
	logger.Info("plan", "恢复计划:", nil)
	logger.Info("plan", "  1. 从存储下载并验证备份文件", nil)
	logger.Info("plan", "  2. 恢复平台元数据（租户、应用、组件）", nil)
	logger.Info("plan", "  3. 恢复 Kubernetes 资源（PV、PVC、部署等）", nil)
	logger.Info("plan", "  4. 验证已恢复的资源", nil)
	logger.Info("plan", "  5. 清理临时文件", nil)

	// 触发异步恢复任务执行
	if h.restoreService != nil {
		restoreReq := &service.CreateRestoreRequest{
			BackupID: req.BackupID,
		}

		if err := h.restoreService.StartRestoreExecution(restoreTask.RestoreID, restoreReq); err != nil {
			logrus.Errorf("Failed to start restore execution: %v", err)
			logger.Error("error", fmt.Sprintf("启动恢复执行失败: %v", err), nil)
			// 不返回错误，因为记录已创建，可以稍后手动触发
		} else {
			logrus.Infof("Restore task execution started: %s", restoreTask.RestoreID)
			logger.Info("status", "恢复任务已启动执行", nil)
		}
	} else {
		logrus.Warn("RestoreService not available, restore task created but not started")
		logger.Info("status", "状态: 等待中 - 等待手动执行", nil)
	}

	// 构造包含备份名称的响应
	taskWithBackup := &models.RestoreTaskWithBackup{
		RestoreTask: *restoreTask,
		BackupName:  backup.BackupName,
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Restore task created successfully (pending execution)",
		Data:    h.toResponse(taskWithBackup),
	})
}

// ListRestores 获取恢复任务列表
// @Summary 获取恢复任务列表
// @Tags Restore
// @Produce json
// @Param backup_id query string false "备份ID"
// @Param status query string false "状态(pending/running/completed/failed/cancelled)"
// @Param offset query int false "偏移量"
// @Param limit query int false "每页数量"
// @Success 200 {object} Response
// @Router /api/restores [get]
func (h *RestoreHandler) ListRestores(c *gin.Context) {
	backupID := c.Query("backup_id")
	status := c.Query("status")
	offset, _ := strconv.Atoi(c.DefaultQuery("offset", "0"))
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "20"))

	var tasks []*models.RestoreTaskWithBackup
	var err error

	// 构建过滤条件
	filters := make(map[string]interface{})
	if backupID != "" {
		filters["backup_id"] = backupID
	}
	if status != "" {
		filters["status"] = status
	}

	// 如果有过滤条件，使用 ListWithFilters，否则使用 List
	if len(filters) > 0 {
		tasks, err = h.restoreDao.ListWithFilters(filters, offset, limit)
	} else {
		tasks, err = h.restoreDao.List(offset, limit)
	}

	if err != nil {
		logrus.Errorf("Failed to list restore tasks: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to list restore tasks: " + err.Error(),
		})
		return
	}

	responses := make([]*RestoreTaskResponse, 0, len(tasks))
	for _, task := range tasks {
		responses = append(responses, h.toResponse(task))
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    responses,
	})
}

// GetRestore 获取恢复任务进度
// @Summary 获取恢复任务进度
// @Tags Restore
// @Produce json
// @Param id path int true "Restore Task ID"
// @Success 200 {object} Response
// @Router /api/restores/{id} [get]
func (h *RestoreHandler) GetRestore(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid restore task ID",
		})
		return
	}

	task, err := h.restoreDao.GetByIDWithBackup(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Restore task not found",
			})
			return
		}
		logrus.Errorf("Failed to get restore task: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get restore task: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    h.toResponse(task),
	})
}

// GetRestoreLogs 获取恢复任务日志
// @Summary 获取恢复任务日志
// @Tags Restore
// @Produce json
// @Param id path int true "Restore Task ID"
// @Success 200 {object} Response
// @Router /api/restores/{id}/logs [get]
func (h *RestoreHandler) GetRestoreLogs(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid restore task ID",
		})
		return
	}

	task, err := h.restoreDao.GetByID(uint(id))
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Restore task not found",
			})
			return
		}
		logrus.Errorf("Failed to get restore task: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get restore task: " + err.Error(),
		})
		return
	}

	// 从事件日志系统获取日志
	if task.EventID == "" {
		c.JSON(http.StatusOK, Response{
			Code:    200,
			Message: "No event ID available",
			Data:    []interface{}{},
		})
		return
	}

	loggerManager := event.GetLoggerManager()
	logger := loggerManager.GetLogger(task.EventID)
	if logger == nil {
		c.JSON(http.StatusOK, Response{
			Code:    200,
			Message: "No logs available",
			Data:    []interface{}{},
		})
		return
	}

	logs := logger.GetLogs()
	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    logs,
	})
}

// ListBackupsFromS3 获取指定S3存储下的所有备份
// @Summary 获取指定S3存储下的所有备份
// @Tags Restore
// @Produce json
// @Param storage_id query string true "存储ID"
// @Success 200 {object} Response
// @Router /api/restores/backups [get]
func (h *RestoreHandler) ListBackupsFromS3(c *gin.Context) {
	storageID := c.Query("storage_id")
	if storageID == "" {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "storage_id is required",
		})
		return
	}

	// 获取存储配置
	s3Storage, err := h.storageDao.GetByStorageID(storageID)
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

	// 检查存储是否启用
	if !s3Storage.Enabled {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Storage is disabled",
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

	// 从 S3 获取备份列表（从 backup-index.json）
	backups, err := s3Client.GetBackupsFromIndex()
	if err != nil {
		// 使用统一错误处理，返回详细错误信息
		HandleError(c, http.StatusInternalServerError, "Failed to get backups from S3", err)
		return
	}

	// 转换为响应格式
	responses := make([]map[string]interface{}, 0, len(backups))
	for _, backup := range backups {
		responses = append(responses, map[string]interface{}{
			"backup_id":     backup.BackupID,
			"backup_name":   backup.BackupName,
			"backup_type":   backup.BackupType,
			"s3_path":       backup.S3Path,
			"backup_size":   backup.BackupSize,
			"checksum":      backup.Checksum,
			"tenant_count":  backup.TenantCount,
			"user_count":    backup.UserCount,
			"app_count":     backup.AppCount,
			"service_count": backup.ServiceCount,
			"pvc_count":     backup.PVCCount,
			"pv_count":      backup.PVCount,
			"created_at":    backup.CreatedAt,
		})
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data: map[string]interface{}{
			"storage_id":   storageID,
			"storage_name": s3Storage.StorageName,
			"total":        len(backups),
			"backups":      responses,
		},
	})
}

// createS3Client 动态创建S3客户端
func (h *RestoreHandler) createS3Client(s3Storage *models.S3Storage) (*storage.S3Client, error) {
	// 解密 SecretKey
	secretKey, err := h.decryptSecretKey(s3Storage.SecretKey)
	if err != nil {
		return nil, fmt.Errorf("failed to decrypt secret key: %w", err)
	}

	// 设置默认 region
	region := s3Storage.Region
	if region == "" {
		region = "us-east-1"
	}

	// 创建 S3 客户端
	return storage.NewS3Client(storage.S3Config{
		Endpoint:  s3Storage.Endpoint,
		Bucket:    s3Storage.Bucket,
		AccessKey: s3Storage.AccessKey,
		SecretKey: secretKey,
		Region:    region,
	})
}

// decryptSecretKey 解密SecretKey（AES-256-GCM）
func (h *RestoreHandler) decryptSecretKey(encryptedKey string) (string, error) {
	// 如果没有配置加密密钥，返回原始值
	if len(h.encryptionKey) == 0 {
		return encryptedKey, nil
	}

	// Base64 解码
	ciphertext, err := base64.StdEncoding.DecodeString(encryptedKey)
	if err != nil {
		// 解码失败，可能是未加密的密钥，直接返回
		return encryptedKey, nil
	}

	// 创建 AES cipher
	block, err := aes.NewCipher(h.encryptionKey)
	if err != nil {
		return "", err
	}

	// 创建 GCM
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}

	// 检查密文长度
	nonceSize := gcm.NonceSize()
	if len(ciphertext) < nonceSize {
		return "", fmt.Errorf("ciphertext too short")
	}

	// 分离 nonce 和密文
	nonce, ciphertext := ciphertext[:nonceSize], ciphertext[nonceSize:]

	// 解密
	plaintext, err := gcm.Open(nil, nonce, ciphertext, nil)
	if err != nil {
		// 解密失败，可能是未加密的密钥，直接返回原值
		return encryptedKey, nil
	}

	return string(plaintext), nil
}

// toResponse 转换为响应结构
func (h *RestoreHandler) toResponse(task *models.RestoreTaskWithBackup) *RestoreTaskResponse {
	return &RestoreTaskResponse{
		ID:             task.ID,
		RestoreID:      task.RestoreID,
		BackupID:       task.BackupID,
		BackupName:     task.BackupName,
		Status:         task.Status,
		TargetRegionID: task.TargetRegionID,
		EventID:        task.EventID,
		ErrorMessage:   task.ErrorMessage,
		StartTime:      task.StartTime,
		EndTime:        task.EndTime,
		CreatedAt:      task.CreatedAt,
		UpdatedAt:      task.UpdatedAt,
	}
}

// SetupRestoreRoutes 设置恢复相关路由
func SetupRestoreRoutes(router *gin.RouterGroup, handler *RestoreHandler) {
	restores := router.Group("/restores")
	{
		restores.POST("", handler.CreateRestore)
		restores.GET("", handler.ListRestores)
		restores.GET("/backups", handler.ListBackupsFromS3) // 获取指定S3下的所有备份
		restores.GET("/:id", handler.GetRestore)
		restores.GET("/:id/logs", handler.GetRestoreLogs)
	}
}
