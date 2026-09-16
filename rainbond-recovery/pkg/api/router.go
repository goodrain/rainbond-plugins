package api

import (
	"net/http"
	"os"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sirupsen/logrus"
)

// RouterConfig 路由配置
type RouterConfig struct {
	StorageHandler  *StorageHandler
	BackupHandler   *BackupHandler
	RestoreHandler  *RestoreHandler
	ScheduleHandler *ScheduleHandler
}

// SetupRouter 设置路由
func SetupRouter(config *RouterConfig) *gin.Engine {
	// 设置Gin模式
	gin.SetMode(gin.ReleaseMode)

	router := gin.New()

	// 检查是否显示堆栈信息（开发环境）
	showStack := os.Getenv("SHOW_ERROR_STACK") == "true" || os.Getenv("GIN_MODE") == "debug"

	// 添加中间件（顺序很重要）
	router.Use(LoggerMiddleware())                // 1. 日志中间件（记录所有请求）
	router.Use(ErrorHandlerMiddleware(showStack)) // 2. 错误处理中间件（捕获panic和错误）
	router.Use(CORSMiddleware())                  // 3. CORS中间件
	router.Use(MaxAllowedMiddleware())            // 4. 文件上传大小限制中间件

	// 健康检查端点
	router.GET("/health", HealthCheck)

	// API路由组
	apiGroup := router.Group("/api")
	{
		// S3存储管理API
		if config != nil && config.StorageHandler != nil {
			SetupStorageRoutes(apiGroup, config.StorageHandler)
		}

		// 备份管理API
		if config != nil && config.BackupHandler != nil {
			SetupBackupRoutes(apiGroup, config.BackupHandler)
		}

		// 恢复管理API
		if config != nil && config.RestoreHandler != nil {
			SetupRestoreRoutes(apiGroup, config.RestoreHandler)
		}

		// 定时策略API
		if config != nil && config.ScheduleHandler != nil {
			SetupScheduleRoutes(apiGroup, config.ScheduleHandler)
		}
	}

	return router
}

// LoggerMiddleware 日志中间件
func LoggerMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		startTime := time.Now()

		c.Next()

		endTime := time.Now()
		latency := endTime.Sub(startTime)

		reqMethod := c.Request.Method
		reqURI := c.Request.RequestURI
		statusCode := c.Writer.Status()
		clientIP := c.ClientIP()

		logrus.WithFields(logrus.Fields{
			"status":  statusCode,
			"latency": latency,
			"ip":      clientIP,
			"method":  reqMethod,
			"uri":     reqURI,
		}).Info("HTTP Request")
	}
}

// CORSMiddleware CORS中间件
func CORSMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Writer.Header().Set("Access-Control-Allow-Origin", "*")
		c.Writer.Header().Set("Access-Control-Allow-Credentials", "true")
		c.Writer.Header().Set("Access-Control-Allow-Headers", "Content-Type, Content-Length, Accept-Encoding, X-CSRF-Token, Authorization, accept, origin, Cache-Control, X-Requested-With")
		c.Writer.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS, GET, PUT, DELETE")

		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}

		c.Next()
	}
}

// MaxAllowedMiddleware 文件上传大小限制中间件
func MaxAllowedMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		// 限制请求体大小为10GB
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 10<<30)
		c.Next()
	}
}

// HealthCheck 健康检查处理器
func HealthCheck(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"status":  "ok",
		"message": "Disaster Backup Plugin is running",
		"time":    time.Now().Format(time.RFC3339),
	})
}
