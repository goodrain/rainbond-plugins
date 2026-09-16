package api

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/goodrain/rainbond-recovery/pkg/dao"
	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/schedule"
	"github.com/robfig/cron/v3"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
)

// ScheduleHandler 定时备份配置处理器
type ScheduleHandler struct {
	scheduleDao    dao.ScheduleDao
	storageDao     dao.S3StorageDao
	dbManager      interface{} // db.Manager - 用于按需初始化 ScheduleManager
	kubeconfigPath string
	encryptionKey  []byte
	workDir        string
}

// ScheduleHandlerConfig ScheduleHandler配置
type ScheduleHandlerConfig struct {
	ScheduleDao    dao.ScheduleDao
	StorageDao     dao.S3StorageDao
	DBManager      interface{} // db.Manager
	KubeconfigPath string
	EncryptionKey  []byte
	WorkDir        string
}

// NewScheduleHandler 创建ScheduleHandler
func NewScheduleHandler(config ScheduleHandlerConfig) *ScheduleHandler {
	return &ScheduleHandler{
		scheduleDao:    config.ScheduleDao,
		storageDao:     config.StorageDao,
		dbManager:      config.DBManager,
		kubeconfigPath: config.KubeconfigPath,
		encryptionKey:  config.EncryptionKey,
		workDir:        config.WorkDir,
	}
}

// getOrInitScheduleManager 获取或初始化 ScheduleManager（按需创建）
func (h *ScheduleHandler) getOrInitScheduleManager() (*schedule.ScheduleManager, error) {
	// 类型断言 dbManager 为 *db.Manager
	dbManager, ok := h.dbManager.(*db.Manager)
	if !ok {
		return nil, errors.New("invalid DBManager type")
	}

	// 获取 ScheduleManager 实例（如果不存在会创建）
	manager := schedule.GetScheduleManager(schedule.ManagerConfig{
		DBManager:      dbManager,
		StorageDao:     h.storageDao,
		ConfigPath:     "", // 禁用文件持久化，只使用数据库
		KubeconfigPath: h.kubeconfigPath,
		EncryptionKey:  h.encryptionKey,
		WorkDir:        h.workDir,
	})

	return manager, nil
}

// CreateSchedule 创建定时备份配置（开启定时任务）
// @Summary 创建定时备份配置
// @Tags Schedule
// @Accept json
// @Produce json
// @Param request body CreateScheduleRequest true "创建定时备份配置请求"
// @Success 200 {object} Response
// @Router /api/schedule [post]
func (h *ScheduleHandler) CreateSchedule(c *gin.Context) {
	var req CreateScheduleRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid request: " + err.Error(),
		})
		return
	}

	// 检查是否已存在策略
	existing, err := h.scheduleDao.Get()
	if err == nil && existing != nil {
		c.JSON(http.StatusConflict, Response{
			Code:    409,
			Message: "Schedule already exists, please use PUT to update or DELETE first",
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

	// 验证cron表达式格式
	if err := h.validateCronExpr(req.CronExpr); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid cron expression: " + err.Error(),
		})
		return
	}

	// 创建配置（默认启用）
	config := &models.ScheduleConfig{
		StorageID: req.StorageID,
		CronExpr:  req.CronExpr,
		Enabled:   true,
	}

	logrus.Infof("Creating schedule config for storage: %s", req.StorageID)
	if err := h.scheduleDao.CreateOrUpdate(config); err != nil {
		logrus.Errorf("Failed to create schedule config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to create schedule config: " + err.Error(),
		})
		return
	}
	logrus.Info("Schedule config created in database")

	// 获取或初始化ScheduleManager并注册定时任务
	logrus.Info("Getting schedule manager...")
	scheduleManager, err := h.getOrInitScheduleManager()
	if err != nil {
		logrus.Errorf("Failed to get schedule manager: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Config saved but failed to initialize schedule manager: " + err.Error(),
		})
		return
	}

	// 添加定时任务（使用 WithoutPersist 版本，因为上面已经保存到数据库了）
	logrus.Infof("Adding schedule task for storage: %s with cron: %s", config.StorageID, config.CronExpr)
	if err := scheduleManager.AddScheduleWithoutPersist(config.StorageID, config.CronExpr, true); err != nil {
		logrus.Errorf("Failed to add schedule task: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Config saved but failed to start schedule task: " + err.Error(),
		})
		return
	}
	logrus.Info("Schedule task added successfully")

	// 确保cron调度器已启动
	logrus.Info("Ensuring cron scheduler is started...")
	if err := scheduleManager.EnsureStarted(); err != nil {
		logrus.Errorf("Failed to start cron scheduler: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Config saved but failed to start cron scheduler: " + err.Error(),
		})
		return
	}
	logrus.Info("Cron scheduler is running")

	// 获取创建后的配置
	createdConfig, err := h.scheduleDao.Get()
	if err != nil {
		logrus.Errorf("Failed to get created config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get created config: " + err.Error(),
		})
		return
	}

	logrus.Infof("Schedule created and started: storage=%s, cron=%s", config.StorageID, config.CronExpr)

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Schedule created and started successfully",
		Data:    h.toResponse(createdConfig),
	})
}

// GetSchedule 获取定时备份配置
// @Summary 获取定时备份配置
// @Tags Schedule
// @Produce json
// @Success 200 {object} Response
// @Router /api/schedule [get]
func (h *ScheduleHandler) GetSchedule(c *gin.Context) {
	config, err := h.scheduleDao.Get()
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			// 查不到配置时，返回 enabled=false 的默认状态
			c.JSON(http.StatusOK, Response{
				Code:    200,
				Message: "Success",
				Data: &ScheduleConfigResponse{
					Enabled: false,
				},
			})
			return
		}
		logrus.Errorf("Failed to get schedule config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get schedule config: " + err.Error(),
		})
		return
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Success",
		Data:    h.toResponse(config),
	})
}

// UpdateSchedule 更新定时备份配置
// @Summary 更新定时备份配置
// @Tags Schedule
// @Accept json
// @Produce json
// @Param request body UpdateScheduleRequest true "更新定时备份配置请求"
// @Success 200 {object} Response
// @Router /api/schedule [put]
func (h *ScheduleHandler) UpdateSchedule(c *gin.Context) {
	var req UpdateScheduleRequest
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

	// 验证cron表达式格式
	if err := h.validateCronExpr(req.CronExpr); err != nil {
		c.JSON(http.StatusBadRequest, Response{
			Code:    400,
			Message: "Invalid cron expression: " + err.Error(),
		})
		return
	}

	// 设置默认值
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	// 创建或更新配置
	config := &models.ScheduleConfig{
		StorageID: req.StorageID,
		CronExpr:  req.CronExpr,
		Enabled:   enabled,
	}

	if err := h.scheduleDao.CreateOrUpdate(config); err != nil {
		logrus.Errorf("Failed to update schedule config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to update schedule config: " + err.Error(),
		})
		return
	}

	// 获取更新后的配置
	updatedConfig, err := h.scheduleDao.Get()
	if err != nil {
		logrus.Errorf("Failed to get updated config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get updated config: " + err.Error(),
		})
		return
	}

	// 获取或初始化ScheduleManager实例（按需创建）
	scheduleManager, err := h.getOrInitScheduleManager()
	if err != nil {
		logrus.Errorf("Failed to get schedule manager: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Config saved but failed to initialize schedule manager: " + err.Error(),
		})
		return
	}

	if updatedConfig.Enabled {
		logrus.Infof("Updating schedule task for storage: %s", updatedConfig.StorageID)

		// 先移除旧的定时任务（使用 WithoutPersist 版本，不删除数据库）
		if err := scheduleManager.RemoveScheduleWithoutPersist(updatedConfig.StorageID); err != nil {
			logrus.Warnf("Failed to remove old schedule (may not exist): %v", err)
		}

		// 添加新的定时任务（使用 WithoutPersist 版本，因为上面已经保存到数据库了）
		logrus.Infof("Adding new schedule task for storage: %s with cron: %s", updatedConfig.StorageID, updatedConfig.CronExpr)
		if err := scheduleManager.AddScheduleWithoutPersist(updatedConfig.StorageID, updatedConfig.CronExpr, true); err != nil {
			logrus.Errorf("Failed to add schedule task: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Config saved but failed to start schedule task: " + err.Error(),
			})
			return
		}

		// 确保cron调度器已启动
		logrus.Info("Ensuring cron scheduler is started...")
		if err := scheduleManager.EnsureStarted(); err != nil {
			logrus.Errorf("Failed to start cron scheduler: %v", err)
			c.JSON(http.StatusInternalServerError, Response{
				Code:    500,
				Message: "Config saved but failed to start cron scheduler: " + err.Error(),
			})
			return
		}

		logrus.Infof("Successfully started schedule task for storage: %s", updatedConfig.StorageID)
	} else {
		logrus.Infof("Disabling schedule task for storage: %s", updatedConfig.StorageID)
		// 禁用时停止定时任务
		if err := scheduleManager.DisableSchedule(updatedConfig.StorageID); err != nil {
			logrus.Warnf("Failed to disable schedule: %v", err)
		}
		logrus.Infof("Schedule task disabled for storage: %s", updatedConfig.StorageID)
	}

	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Schedule config updated successfully",
		Data:    h.toResponse(updatedConfig),
	})
}

// DeleteSchedule 删除定时备份配置
// @Summary 删除定时备份配置
// @Tags Schedule
// @Produce json
// @Success 200 {object} Response
// @Router /api/schedule [delete]
func (h *ScheduleHandler) DeleteSchedule(c *gin.Context) {
	logrus.Info("Starting DeleteSchedule...")

	// 1. 先检查是否存在配置
	logrus.Info("Checking if schedule config exists...")
	config, err := h.scheduleDao.Get()
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			logrus.Warn("Schedule config not found")
			c.JSON(http.StatusNotFound, Response{
				Code:    404,
				Message: "Schedule config not found",
			})
			return
		}
		logrus.Errorf("Failed to get schedule config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to get schedule config: " + err.Error(),
		})
		return
	}
	logrus.Infof("Found schedule config for storage: %s", config.StorageID)

	// 2. 先删除数据库配置
	logrus.Info("Deleting schedule config from database...")
	if err := h.scheduleDao.Delete(); err != nil {
		logrus.Errorf("Failed to delete schedule config: %v", err)
		c.JSON(http.StatusInternalServerError, Response{
			Code:    500,
			Message: "Failed to delete schedule config: " + err.Error(),
		})
		return
	}
	logrus.Info("Schedule config deleted from database")

	// 3. 停止定时任务（使用 WithoutPersist 版本，因为上面已经删除数据库了）
	logrus.Info("Getting schedule manager...")
	scheduleManager, err := h.getOrInitScheduleManager()
	if err != nil {
		logrus.Warnf("Failed to get schedule manager, skipping task removal: %v", err)
	} else {
		logrus.Infof("Removing schedule task for storage: %s", config.StorageID)
		if err := scheduleManager.RemoveScheduleWithoutPersist(config.StorageID); err != nil {
			logrus.Warnf("Failed to remove schedule task (may not exist): %v", err)
		} else {
			logrus.Infof("Schedule task removed for storage: %s", config.StorageID)
		}
	}

	logrus.Info("DeleteSchedule completed successfully")
	c.JSON(http.StatusOK, Response{
		Code:    200,
		Message: "Schedule config deleted successfully",
	})
}

// validateCronExpr 验证cron表达式格式
func (h *ScheduleHandler) validateCronExpr(cronExpr string) error {
	// 使用带秒的cron解析器（与ScheduleManager一致）
	parser := cron.NewParser(cron.Second | cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow | cron.Descriptor)

	_, err := parser.Parse(cronExpr)
	if err != nil {
		return err
	}

	return nil
}

// toResponse 转换为响应结构
func (h *ScheduleHandler) toResponse(config *models.ScheduleConfig) *ScheduleConfigResponse {
	return &ScheduleConfigResponse{
		ID:        config.ID,
		StorageID: config.StorageID,
		CronExpr:  config.CronExpr,
		Enabled:   config.Enabled,
		CreatedAt: config.CreatedAt,
		UpdatedAt: config.UpdatedAt,
	}
}

// SetupScheduleRoutes 设置定时备份配置相关路由
func SetupScheduleRoutes(router *gin.RouterGroup, handler *ScheduleHandler) {
	router.POST("/schedule", handler.CreateSchedule)   // 创建定时策略（开启任务）
	router.GET("/schedule", handler.GetSchedule)       // 查看当前策略
	router.PUT("/schedule", handler.UpdateSchedule)    // 修改策略（更新任务）
	router.DELETE("/schedule", handler.DeleteSchedule) // 删除策略（停止任务）
}
