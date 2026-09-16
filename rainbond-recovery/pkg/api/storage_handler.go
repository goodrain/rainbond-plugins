package api

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"os"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/goodrain/rainbond-recovery/pkg/dao"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// StorageHandler S3存储管理处理器
type StorageHandler struct {
	storageDao    dao.S3StorageDao
	encryptionKey []byte // AES-256密钥，32字节
}

// NewStorageHandler 创建StorageHandler
func NewStorageHandler(storageDao dao.S3StorageDao) *StorageHandler {
	// 从环境变量读取加密密钥，如果未设置则使用默认密钥
	encryptionKeyStr := os.Getenv("ENCRYPTION_KEY")
	if encryptionKeyStr == "" {
		// 使用默认密钥（仅用于开发环境，生产环境必须设置环境变量）
		encryptionKeyStr = "rainbond-disaster-backup-key-32b"
		logrus.Warn("ENCRYPTION_KEY not set, using default key (not recommended for production)")
	}

	// 确保密钥长度为32字节（AES-256）
	key := []byte(encryptionKeyStr)
	if len(key) < 32 {
		// 如果密钥长度不足32字节，使用SHA-256哈希
		hash := sha256.Sum256(key)
		key = hash[:]
		logrus.Warn("ENCRYPTION_KEY length < 32 bytes, using SHA-256 hash")
	} else if len(key) > 32 {
		// 如果密钥长度超过32字节，截取前32字节
		key = key[:32]
		logrus.Warn("ENCRYPTION_KEY length > 32 bytes, truncating to 32 bytes")
	}

	return &StorageHandler{
		storageDao:    storageDao,
		encryptionKey: key,
	}
}

// CreateStorage 创建S3存储配置
// @Summary 创建S3存储配置
// @Tags Storage
// @Accept json
// @Produce json
// @Param request body CreateS3StorageRequest true "创建S3存储配置请求"
// @Success 200 {object} Response
// @Router /api/storages [post]
func (h *StorageHandler) CreateStorage(c *gin.Context) {
	var req CreateS3StorageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid request: " + err.Error(),
		})
		return
	}

	// 加密SecretKey
	encryptedSecret, err := h.encrypt(req.SecretKey)
	if err != nil {
		logrus.Errorf("Failed to encrypt secret key: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to encrypt secret key",
		})
		return
	}

	// 如果设置为默认存储，先清除其他存储的默认标记
	if req.IsDefault {
		if err := h.storageDao.ClearAllDefaults(); err != nil {
			logrus.Errorf("Failed to clear default flags: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Failed to clear default flags: " + err.Error(),
			})
			return
		}
		logrus.Info("Cleared all default flags before creating new default storage")
	}

	// 创建存储配置
	storage := &models.S3Storage{
		StorageID:   uuid.New().String()[:32],
		StorageName: req.StorageName,
		Endpoint:    req.Endpoint,
		Bucket:      req.Bucket,
		AccessKey:   req.AccessKey,
		SecretKey:   encryptedSecret,
		Region:      req.Region,
		IsDefault:   req.IsDefault,
		Enabled:     true,
	}

	if err := h.storageDao.Create(storage); err != nil {
		logrus.Errorf("Failed to create storage: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to create storage: " + err.Error(),
		})
		return
	}

	// 自动创建 S3 bucket（如果不存在）
	bucketCreated := false
	if err := h.ensureBucketExists(req.Endpoint, req.Bucket, req.AccessKey, req.SecretKey, req.Region); err != nil {
		logrus.Warnf("Failed to auto-create bucket '%s': %v", req.Bucket, err)
		// 不中断流程，记录警告信息，让用户可以手动创建
	} else {
		bucketCreated = true
		logrus.Infof("Bucket '%s' is ready (created or already exists)", req.Bucket)
	}

	message := "Storage created successfully"
	if bucketCreated {
		message = "Storage created successfully and bucket is ready"
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: message,
		Data:    h.toResponse(storage),
	})
}

// ListStorages 列表查询S3存储配置
// @Summary 列表查询S3存储配置
// @Tags Storage
// @Produce json
// @Param type query string false "存储类型过滤: system(仅系统存储), user(仅用户存储), 不传或传其他值查询所有"
// @Success 200 {object} Response
// @Router /api/storages [get]
func (h *StorageHandler) ListStorages(c *gin.Context) {
	// 获取查询参数
	storageType := c.Query("type")

	var storages []*models.S3Storage
	var err error

	// 根据类型参数查询
	if storageType != "" {
		storages, err = h.storageDao.ListByType(storageType)
	} else {
		storages, err = h.storageDao.List()
	}

	if err != nil {
		logrus.Errorf("Failed to list storages: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to list storages: " + err.Error(),
		})
		return
	}

	responses := make([]*S3StorageResponse, 0, len(storages))
	for _, storage := range storages {
		responses = append(responses, h.toResponse(storage))
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    responses,
	})
}

// GetStorage 获取单个S3存储配置
// @Summary 获取单个S3存储配置
// @Tags Storage
// @Produce json
// @Param id path int true "Storage ID"
// @Success 200 {object} Response
// @Router /api/storages/{id} [get]
func (h *StorageHandler) GetStorage(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid storage ID",
		})
		return
	}

	storage, err := h.storageDao.GetByID(uint(id))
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

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    h.toResponse(storage),
	})
}

// UpdateStorage 更新S3存储配置
// @Summary 更新S3存储配置
// @Tags Storage
// @Accept json
// @Produce json
// @Param id path int true "Storage ID"
// @Param request body UpdateS3StorageRequest true "更新S3存储配置请求"
// @Success 200 {object} Response
// @Router /api/storages/{id} [put]
func (h *StorageHandler) UpdateStorage(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid storage ID",
		})
		return
	}

	var req UpdateS3StorageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid request: " + err.Error(),
		})
		return
	}

	// 获取现有配置
	storage, err := h.storageDao.GetByID(uint(id))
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

	// 如果要设置为默认存储，先清除其他存储的默认标记
	if req.IsDefault != nil && *req.IsDefault {
		if err := h.storageDao.ClearAllDefaults(); err != nil {
			logrus.Errorf("Failed to clear default flags: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Failed to clear default flags: " + err.Error(),
			})
			return
		}
		logrus.Info("Cleared all default flags before updating to default storage")
	}

	// 更新字段
	if req.StorageName != "" {
		storage.StorageName = req.StorageName
	}
	if req.Endpoint != "" {
		storage.Endpoint = req.Endpoint
	}
	if req.Bucket != "" {
		storage.Bucket = req.Bucket
	}
	if req.AccessKey != "" {
		storage.AccessKey = req.AccessKey
	}
	if req.SecretKey != "" {
		// 加密新的SecretKey
		encryptedSecret, err := h.encrypt(req.SecretKey)
		if err != nil {
			logrus.Errorf("Failed to encrypt secret key: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Failed to encrypt secret key",
			})
			return
		}
		storage.SecretKey = encryptedSecret
	}
	if req.Region != "" {
		storage.Region = req.Region
	}
	if req.IsDefault != nil {
		storage.IsDefault = *req.IsDefault
	}
	if req.Enabled != nil {
		storage.Enabled = *req.Enabled
	}

	if err := h.storageDao.Update(storage); err != nil {
		logrus.Errorf("Failed to update storage: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to update storage: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Storage updated successfully",
		Data:    h.toResponse(storage),
	})
}

// DeleteStorage 删除S3存储配置
// @Summary 删除S3存储配置
// @Tags Storage
// @Produce json
// @Param id path int true "Storage ID"
// @Success 200 {object} Response
// @Router /api/storages/{id} [delete]
func (h *StorageHandler) DeleteStorage(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid storage ID",
		})
		return
	}

	// 先获取存储配置，检查是否为系统存储
	storage, err := h.storageDao.GetByID(uint(id))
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

	// 禁止删除系统存储
	if storage.IsSystem {
		c.JSON(http.StatusForbidden, Response{
			Code:    403,
			Message: "Cannot delete system storage. This storage is system-managed and required for basic operations.",
		})
		return
	}

	if err := h.storageDao.Delete(uint(id)); err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Storage not found",
			})
			return
		}
		logrus.Errorf("Failed to delete storage: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to delete storage: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Storage deleted successfully",
	})
}

// TestConnection 测试S3连接
// @Summary 测试S3连接
// @Tags Storage
// @Accept json
// @Produce json
// @Param id path int true "Storage ID"
// @Success 200 {object} Response
// @Router /api/storages/{id}/test [post]
func (h *StorageHandler) TestConnection(c *gin.Context) {
	idStr := c.Param("id")
	id, err := strconv.ParseUint(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid storage ID",
		})
		return
	}

	storage, err := h.storageDao.GetByID(uint(id))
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

	// 解密SecretKey
	decryptedSecret, err := h.decrypt(storage.SecretKey)
	if err != nil {
		logrus.Errorf("Failed to decrypt secret key: %v", err)
		c.JSON(http.StatusOK, Response{
			Code:    200,
			Message: "Success",
			Data: TestConnectionResponse{
				Success: false,
				Message: "Failed to decrypt secret key: " + err.Error(),
			},
		})
		return
	}

	// 测试S3连接
	success, message := h.testS3Connection(storage.Endpoint, storage.Bucket, storage.AccessKey, decryptedSecret, storage.Region)

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data: TestConnectionResponse{
			Success: success,
			Message: message,
		},
	})
}

// toResponse 转换为响应结构，掩码处理SecretKey
func (h *StorageHandler) toResponse(storage *models.S3Storage) *S3StorageResponse {
	// 掩码处理SecretKey，只显示前4位和后4位
	maskedSecret := h.maskSecret(storage.SecretKey)

	return &S3StorageResponse{
		ID:          storage.ID,
		StorageID:   storage.StorageID,
		StorageName: storage.StorageName,
		Endpoint:    storage.Endpoint,
		Bucket:      storage.Bucket,
		AccessKey:   storage.AccessKey,
		SecretKey:   maskedSecret,
		Region:      storage.Region,
		IsDefault:   storage.IsDefault,
		IsSystem:    storage.IsSystem,
		Enabled:     storage.Enabled,
		CreatedAt:   storage.CreatedAt,
		UpdatedAt:   storage.UpdatedAt,
	}
}

// maskSecret 掩码处理密钥
func (h *StorageHandler) maskSecret(secret string) string {
	if len(secret) <= 8 {
		return "****"
	}
	return secret[:4] + "****" + secret[len(secret)-4:]
}

// encrypt 使用AES-256-GCM加密
func (h *StorageHandler) encrypt(plaintext string) (string, error) {
	block, err := aes.NewCipher(h.encryptionKey)
	if err != nil {
		return "", err
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}

	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}

	ciphertext := gcm.Seal(nonce, nonce, []byte(plaintext), nil)
	return base64.StdEncoding.EncodeToString(ciphertext), nil
}

// decrypt 使用AES-256-GCM解密
func (h *StorageHandler) decrypt(ciphertext string) (string, error) {
	data, err := base64.StdEncoding.DecodeString(ciphertext)
	if err != nil {
		return "", err
	}

	block, err := aes.NewCipher(h.encryptionKey)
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

// ensureBucketExists 确保S3 bucket存在，如果不存在则创建
func (h *StorageHandler) ensureBucketExists(endpoint, bucket, accessKey, secretKey, region string) error {
	// 如果region为空，使用默认值
	if region == "" {
		region = "us-east-1"
	}

	// 创建S3客户端
	s3Client, err := storage.NewS3Client(storage.S3Config{
		Endpoint:  endpoint,
		Bucket:    bucket,
		AccessKey: accessKey,
		SecretKey: secretKey,
		Region:    region,
	})
	if err != nil {
		return err
	}

	// 检查bucket是否存在
	exists, err := s3Client.BucketExists()
	if err != nil {
		return err
	}

	// 如果bucket不存在，创建它
	if !exists {
		logrus.Infof("Bucket '%s' does not exist, creating it...", bucket)
		if err := s3Client.CreateBucket(); err != nil {
			return err
		}
		logrus.Infof("Successfully created bucket: %s", bucket)
	} else {
		logrus.Infof("Bucket '%s' already exists", bucket)
	}

	return nil
}

// testS3Connection 测试S3连接
func (h *StorageHandler) testS3Connection(endpoint, bucket, accessKey, secretKey, region string) (bool, string) {
	// 如果region为空，使用默认值
	if region == "" {
		region = "us-east-1"
	}

	// 创建S3客户端
	s3Client, err := storage.NewS3Client(storage.S3Config{
		Endpoint:  endpoint,
		Bucket:    bucket,
		AccessKey: accessKey,
		SecretKey: secretKey,
		Region:    region,
	})
	if err != nil {
		logrus.Errorf("Failed to create S3 client: %v", err)
		return false, "Failed to create S3 client: " + err.Error()
	}

	// 检查bucket是否存在
	exists, err := s3Client.BucketExists()
	if err != nil {
		logrus.Errorf("Failed to check bucket existence: %v", err)
		return false, "Failed to check bucket existence: " + err.Error()
	}

	// 如果bucket不存在，创建它
	if !exists {
		logrus.Infof("Bucket '%s' does not exist, creating it...", bucket)
		if err := s3Client.CreateBucket(); err != nil {
			logrus.Errorf("Failed to create bucket: %v", err)
			return false, "Bucket does not exist and failed to create: " + err.Error()
		}
		logrus.Infof("Successfully created bucket: %s", bucket)
	}

	// 尝试列出bucket中的对象来测试连接
	// 这个操作会验证：1. 网络连接 2. 认证信息 3. bucket访问权限
	_, err = s3Client.ListObjects("")
	if err != nil {
		logrus.Errorf("S3 connection test failed: %v", err)
		return false, "Connection test failed: " + err.Error()
	}

	message := "Connection successful. Bucket is accessible."
	if !exists {
		message = "Connection successful. Bucket was created and is now accessible."
	}

	logrus.Infof("S3 connection test successful: %s/%s", endpoint, bucket)
	return true, message
}

// SetupStorageRoutes 设置存储相关路由
func SetupStorageRoutes(router *gin.RouterGroup, handler *StorageHandler) {
	storages := router.Group("/storages")
	{
		storages.POST("", handler.CreateStorage)
		storages.GET("", handler.ListStorages)
		storages.GET("/:id", handler.GetStorage)
		storages.PUT("/:id", handler.UpdateStorage)
		storages.DELETE("/:id", handler.DeleteStorage)
		storages.POST("/:id/test", handler.TestConnection)
	}
}
