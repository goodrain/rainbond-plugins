package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/api"
	"github.com/goodrain/rainbond-recovery/pkg/dao"
	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/event"
	"github.com/goodrain/rainbond-recovery/pkg/k8s"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/schedule"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/sirupsen/logrus"
	"github.com/spf13/pflag"
	"gorm.io/gorm"
)

var (
	port = pflag.IntP("port", "p", 8080, "HTTP server port")
	help = pflag.BoolP("help", "h", false, "Show help message")

	// 上传目录
	uploadDir = pflag.String("upload-dir", "/data/backups/uploaded", "Upload directory for backup files")

	// Plugin数据库配置（兼容DSN和分开配置两种方式）
	pluginDBDSN  = pflag.String("plugin-db-dsn", "", "Plugin database DSN (format: user:pass@tcp(host:port)/dbname)")
	pluginDBHost = pflag.String("plugin-db-host", "", "Plugin database host")
	pluginDBPort = pflag.Int("plugin-db-port", 3306, "Plugin database port")
	pluginDBUser = pflag.String("plugin-db-user", "", "Plugin database username")
	pluginDBPass = pflag.String("plugin-db-password", "", "Plugin database password")
	pluginDBName = pflag.String("plugin-db-name", "", "Plugin database name")

	// Console数据库配置（只读）
	consoleDBDSN  = pflag.String("console-db-dsn", "", "Console database DSN (read-only)")
	consoleDBHost = pflag.String("console-db-host", "", "Console database host")
	consoleDBPort = pflag.Int("console-db-port", 3306, "Console database port")
	consoleDBUser = pflag.String("console-db-user", "", "Console database username")
	consoleDBPass = pflag.String("console-db-password", "", "Console database password")
	consoleDBName = pflag.String("console-db-name", "", "Console database name")

	// Region数据库配置（只读）
	regionDBDSN  = pflag.String("region-db-dsn", "", "Region database DSN (read-only)")
	regionDBHost = pflag.String("region-db-host", "", "Region database host")
	regionDBPort = pflag.Int("region-db-port", 3306, "Region database port")
	regionDBUser = pflag.String("region-db-user", "", "Region database username")
	regionDBPass = pflag.String("region-db-password", "", "Region database password")
	regionDBName = pflag.String("region-db-name", "", "Region database name")
)

// getEnvOrDefault 获取环境变量或使用默认值
func getEnvOrDefault(envKey, defaultValue string) string {
	if value := os.Getenv(envKey); value != "" {
		return value
	}
	return defaultValue
}

// buildDSN 构建数据库DSN字符串
// 优先级：1. DSN参数 2. 环境变量 3. 命令行参数
func buildDSN(dsnFlag, hostFlag, userFlag, passFlag, nameFlag string, portFlag int, envPrefix string) string {
	// 如果提供了完整的DSN，直接使用
	if dsnFlag != "" {
		return dsnFlag
	}

	// 从环境变量或命令行参数读取
	host := getEnvOrDefault(envPrefix+"_HOST", hostFlag)
	port := getEnvOrDefault(envPrefix+"_PORT", fmt.Sprintf("%d", portFlag))
	user := getEnvOrDefault(envPrefix+"_USER", userFlag)
	pass := getEnvOrDefault(envPrefix+"_PASSWORD", passFlag)
	name := getEnvOrDefault(envPrefix+"_NAME", nameFlag)

	// 如果host为空，说明没有配置
	if host == "" {
		return ""
	}

	// 组装DSN: user:pass@tcp(host:port)/dbname?charset=utf8mb4&parseTime=True&loc=Local
	return fmt.Sprintf("%s:%s@tcp(%s:%s)/%s?charset=utf8mb4&parseTime=True&loc=Local",
		user, pass, host, port, name)
}

// buildDSNWithK8s 构建数据库DSN字符串,优先从RainbondCluster资源读取
// 优先级：1. RainbondCluster资源 2. DSN参数 3. 环境变量 4. 命令行参数
func buildDSNWithK8s(k8sDBConfig *k8s.DatabaseCredentials, dsnFlag, hostFlag, userFlag, passFlag, nameFlag string, portFlag int, envPrefix string) string {
	// 如果从 RainbondCluster 读取到了配置，优先使用
	if k8sDBConfig != nil && k8sDBConfig.Host != "" {
		port := k8sDBConfig.Port
		if port == 0 {
			port = 3306 // 默认MySQL端口
		}
		return fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=True&loc=Local",
			k8sDBConfig.Username, k8sDBConfig.Password, k8sDBConfig.Host, port, k8sDBConfig.Name)
	}

	// 降级到原有的 buildDSN 逻辑
	return buildDSN(dsnFlag, hostFlag, userFlag, passFlag, nameFlag, portFlag, envPrefix)
}

func main() {
	pflag.Parse()

	if *help {
		pflag.Usage()
		return
	}

	// 配置日志
	logrus.SetFormatter(&logrus.TextFormatter{
		FullTimestamp: true,
	})
	logrus.SetLevel(logrus.InfoLevel)

	// 从环境变量读取HTTP端口（优先级：命令行 > 环境变量）
	httpPort := *port
	if envPort := os.Getenv("HTTP_PORT"); envPort != "" && *port == 8080 {
		if p, err := strconv.Atoi(envPort); err == nil {
			httpPort = p
		}
	}

	// 从环境变量读取上传目录（优先级：命令行 > 环境变量）
	uploadDirectory := *uploadDir
	if envDir := os.Getenv("UPLOAD_DIR"); envDir != "" && *uploadDir == "/data/backups/uploaded" {
		uploadDirectory = envDir
	}

	logrus.Info("Starting Rainbond Disaster Backup Plugin...")
	logrus.Infof("HTTP Port: %d", httpPort)
	logrus.Infof("Upload Directory: %s", uploadDirectory)

	// 读取kubeconfig路径
	kubeconfigPath := os.Getenv("KUBECONFIG")

	// 尝试从 RainbondCluster 资源读取数据库配置
	logrus.Debug("Attempting to load database config from RainbondCluster resource...")
	consoleK8sConfig, regionK8sConfig := k8s.GetDatabaseConfigFromRainbondCluster(kubeconfigPath)

	// 构建数据库DSN
	// Plugin数据库不从RainbondCluster读取,继续使用原有逻辑
	pluginDSN := buildDSN(*pluginDBDSN, *pluginDBHost, *pluginDBUser, *pluginDBPass, *pluginDBName, *pluginDBPort, "MYSQL")
	// Console和Region数据库优先从RainbondCluster读取,如果读取失败则降级到环境变量/命令行参数
	consoleDSN := buildDSNWithK8s(consoleK8sConfig, *consoleDBDSN, *consoleDBHost, *consoleDBUser, *consoleDBPass, *consoleDBName, *consoleDBPort, "CONSOLE_DB")
	regionDSN := buildDSNWithK8s(regionK8sConfig, *regionDBDSN, *regionDBHost, *regionDBUser, *regionDBPass, *regionDBName, *regionDBPort, "REGION_DB")

	// 初始化数据库连接
	var dbConn *gorm.DB
	var dbManager *db.Manager

	// 如果没有提供 Plugin DSN，使用持久化 SQLite 文件
	if pluginDSN == "" {
		// 使用默认 SQLite 文件路径
		sqliteDir := "/data/rainbond-recovery"
		sqlitePath := filepath.Join(sqliteDir, "rainbond-recovery.db")

		// 确保目录存在
		if err := os.MkdirAll(sqliteDir, 0755); err != nil {
			logrus.Fatalf("Failed to create SQLite directory %s: %v", sqliteDir, err)
		}

		pluginDSN = sqlitePath
		logrus.Infof("Database DSN not provided, using SQLite database: %s", sqlitePath)
	}

	// 使用 db.Manager 初始化数据库（支持 MySQL 和 SQLite）
	var err error
	dbManager, err = db.NewManager(db.Config{
		PluginDBDSN:  pluginDSN,
		ConsoleDBDSN: consoleDSN,
		RegionDBDSN:  regionDSN,
	})
	if err != nil {
		logrus.Fatalf("Failed to initialize database: %v", err)
	}

	// 自动迁移数据库表并初始化默认数据
	if err := dbManager.CheckTable(); err != nil {
		logrus.Warnf("Failed to migrate database: %v", err)
	} else {
		logrus.Info("Database migration completed")
	}

	dbConn = dbManager.GetPluginDB()
	logrus.Info("Database connected")

	// 初始化DAO层
	storageDao := dao.NewS3StorageDao(dbConn)
	backupDao := dao.NewBackupDao(dbConn)
	restoreDao := dao.NewRestoreTaskDao(dbConn)
	scheduleDao := dao.NewScheduleDao(dbConn)

	// 初始化事件日志系统（带数据库持久化）
	logrus.Info("Initializing event logger manager...")
	loggerManager := event.GetLoggerManagerWithDB(dbManager)
	logrus.Info("Event logger manager initialized")

	// 读取加密密钥（与 StorageHandler 使用相同的处理逻辑）
	encryptionKeyStr := os.Getenv("ENCRYPTION_KEY")
	if encryptionKeyStr == "" {
		encryptionKeyStr = "rainbond-disaster-backup-key-32b"
		logrus.Warn("ENCRYPTION_KEY not set, using default key")
	}

	// 确保密钥长度为32字节（AES-256）- 与 StorageHandler 逻辑一致
	encryptionKey := []byte(encryptionKeyStr)
	if len(encryptionKey) < 32 {
		// 如果密钥长度不足32字节，使用SHA-256哈希
		hash := sha256.Sum256(encryptionKey)
		encryptionKey = hash[:]
		logrus.Warn("ENCRYPTION_KEY length < 32 bytes, using SHA-256 hash")
	} else if len(encryptionKey) > 32 {
		// 如果密钥长度超过32字节，截取前32字节
		encryptionKey = encryptionKey[:32]
		logrus.Warn("ENCRYPTION_KEY length > 32 bytes, truncating to 32 bytes")
	}

	// kubeconfigPath 已在前面读取
	if kubeconfigPath == "" {
		logrus.Info("KUBECONFIG not set, will use in-cluster config when creating backups")
	} else {
		logrus.Infof("KUBECONFIG set to: %s", kubeconfigPath)
	}

	// 初始化工作目录
	workDirectory := filepath.Join(uploadDirectory, "..", "work")
	if err := os.MkdirAll(workDirectory, 0755); err != nil {
		logrus.Fatalf("Failed to create work directory: %v", err)
	}
	logrus.Infof("Work directory: %s", workDirectory)

	// 初始化RestoreService
	restoreService := service.NewRestoreService(service.RestoreServiceConfig{
		DBManager:     dbManager,
		S3Client:      nil, // S3客户端将根据备份的存储配置动态创建
		WorkDir:       workDirectory,
		UploadDir:     uploadDirectory,
		EncryptionKey: encryptionKey,
	})
	logrus.Info("RestoreService initialized")

	// 初始化API处理器
	storageHandler := api.NewStorageHandler(storageDao)
	backupHandler := api.NewBackupHandler(api.BackupHandlerConfig{
		BackupDao:      backupDao,
		StorageDao:     storageDao,
		UploadDir:      uploadDirectory,
		DBManager:      dbManager,
		KubeconfigPath: kubeconfigPath,
		EncryptionKey:  encryptionKey,
	})
	restoreHandler := api.NewRestoreHandler(api.RestoreHandlerConfig{
		RestoreDao:     restoreDao,
		BackupDao:      backupDao,
		StorageDao:     storageDao,
		RestoreService: restoreService,
		EncryptionKey:  encryptionKey,
	})
	scheduleHandler := api.NewScheduleHandler(api.ScheduleHandlerConfig{
		ScheduleDao:    scheduleDao,
		StorageDao:     storageDao,
		DBManager:      dbManager,
		KubeconfigPath: kubeconfigPath,
		EncryptionKey:  encryptionKey,
		WorkDir:        filepath.Join(uploadDirectory, "..", "work"), // /data/backups/work
	})

	// 检查是否存在已启用的定时策略，如果存在则启动定时备份管理器
	if dbManager != nil {
		// 查询数据库中是否存在已启用的定时策略
		var count int64
		if err := dbConn.Model(&models.ScheduleConfig{}).Where("enabled = ?", true).Count(&count).Error; err != nil {
			logrus.Warnf("Failed to check schedule config: %v", err)
		} else if count > 0 {
			// 存在已启用的策略，初始化并启动 ScheduleManager
			logrus.Infof("Found %d enabled schedule(s), initializing schedule manager...", count)
			scheduleManager := schedule.GetScheduleManager(schedule.ManagerConfig{
				DBManager:      dbManager,
				StorageDao:     storageDao,
				ConfigPath:     "", // 禁用文件持久化，只使用数据库
				KubeconfigPath: kubeconfigPath,
				EncryptionKey:  encryptionKey,
				WorkDir:        filepath.Join(uploadDirectory, "..", "work"),
			})

			// 启动定时管理器，会自动加载数据库中的已启用策略
			if err := scheduleManager.Start(); err != nil {
				logrus.Warnf("Failed to start schedule manager: %v", err)
			} else {
				logrus.Info("Schedule manager started successfully")
			}
		} else {
			// 没有已启用的策略，不启动 ScheduleManager（延迟初始化）
			logrus.Info("No enabled schedule found, schedule manager will be initialized on first schedule creation")
		}
	} else {
		logrus.Info("Schedule manager disabled (no database configured)")
	}

	// 启动HTTP服务器
	router := api.SetupRouter(&api.RouterConfig{
		StorageHandler:  storageHandler,
		BackupHandler:   backupHandler,
		RestoreHandler:  restoreHandler,
		ScheduleHandler: scheduleHandler,
	})
	addr := fmt.Sprintf(":%d", httpPort)

	srv := &http.Server{
		Addr:    addr,
		Handler: router,
	}

	// 在goroutine中启动服务器
	go func() {
		logrus.Infof("HTTP server listening on %s", addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			logrus.Fatalf("Failed to start HTTP server: %v", err)
		}
	}()

	logrus.Info("Service started successfully")

	// 等待退出信号
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	logrus.Info("Shutting down service...")

	// 停止定时备份管理器（如果存在）
	if err := schedule.StopIfExists(); err != nil {
		logrus.Errorf("Failed to stop schedule manager: %v", err)
	}

	// 关闭事件日志管理器
	loggerManager.Close()
	logrus.Info("Event logger manager closed")

	// 优雅关闭HTTP服务器
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	if err := srv.Shutdown(ctx); err != nil {
		logrus.Errorf("Server forced to shutdown: %v", err)
	}

	logrus.Info("Service stopped")
}
