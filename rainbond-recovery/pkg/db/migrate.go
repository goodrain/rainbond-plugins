package db

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"sync"

	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
	"gorm.io/driver/mysql"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// Manager 数据库管理器
type Manager struct {
	pluginDB      *gorm.DB
	consoleDB     *gorm.DB // 读写(恢复时需要写入)
	regionDB      *gorm.DB // 读写(恢复时需要写入)
	consoleDSN    string   // Console数据库DSN
	regionDSN     string   // Region数据库DSN
	initOnce      sync.Once
	models        []models.Interface
	encryptionKey []byte // AES-256密钥，32字节
}

// Config 数据库配置
type Config struct {
	PluginDBDSN  string
	ConsoleDBDSN string
	RegionDBDSN  string
}

// NewManager 创建数据库管理器
func NewManager(config Config) (*Manager, error) {
	// 从环境变量读取加密密钥，如果未设置则使用默认密钥
	encryptionKeyStr := os.Getenv("ENCRYPTION_KEY")
	if encryptionKeyStr == "" {
		// 使用默认密钥（仅用于开发环境，生产环境必须设置环境变量）
		encryptionKeyStr = "rainbond-disaster-backup-key-32b"
		logrus.Warn("ENCRYPTION_KEY not set, using default key (not recommended for production)")
	}

	// 确保密钥长度为32字节（AES-256）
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

	m := &Manager{
		models: []models.Interface{
			&models.S3Storage{},
			&models.Backup{},
			&models.RestoreTask{},
			&models.ScheduleConfig{},
			&models.EventLog{},
		},
		encryptionKey: encryptionKey,
	}

	// 连接Plugin数据库（读写）
	if config.PluginDBDSN != "" {
		db, err := openDatabase(config.PluginDBDSN)
		if err != nil {
			return nil, fmt.Errorf("failed to connect to plugin database: %w", err)
		}
		m.pluginDB = db
		logrus.Info("Plugin database connected")
	}

	// 连接Console数据库（读写,恢复时需要写入）
	if config.ConsoleDBDSN != "" {
		db, err := openDatabase(config.ConsoleDBDSN)
		if err != nil {
			logrus.Warnf("Failed to connect to console database: %v", err)
		} else {
			m.consoleDB = db
			m.consoleDSN = config.ConsoleDBDSN
			logrus.Info("Console database connected")
		}
	}

	// 连接Region数据库（读写,恢复时需要写入）
	if config.RegionDBDSN != "" {
		db, err := openDatabase(config.RegionDBDSN)
		if err != nil {
			logrus.Warnf("Failed to connect to region database: %v", err)
		} else {
			m.regionDB = db
			m.regionDSN = config.RegionDBDSN
			logrus.Info("Region database connected")
		}
	}

	return m, nil
}

// openDatabase 根据DSN打开数据库连接
// 支持 MySQL 和 SQLite
func openDatabase(dsn string) (*gorm.DB, error) {
	config := &gorm.Config{
		Logger: logger.Default.LogMode(logger.Error), // 只打印错误
	}

	// 判断是否是 SQLite
	// 1. :memory: - 内存数据库
	// 2. *.db 或 *.db? - 文件数据库
	// 3. file: 开头 - 文件数据库
	if dsn == ":memory:" ||
	   strings.HasSuffix(dsn, ".db") ||
	   strings.Contains(dsn, ".db?") ||
	   strings.HasPrefix(dsn, "file:") {

		// 对于内存数据库，使用共享缓存模式
		// 这样所有连接都访问同一个数据库实例
		if dsn == ":memory:" {
			dsn = "file::memory:?cache=shared"
			logrus.Info("Opening SQLite in-memory database with shared cache")
		} else {
			logrus.Infof("Opening SQLite database: %s", dsn)
		}

		db, err := gorm.Open(sqlite.Open(dsn), config)
		if err != nil {
			return nil, err
		}

		// 对于 SQLite，限制连接池大小
		// 特别是内存数据库，确保所有连接访问同一个实例
		sqlDB, err := db.DB()
		if err != nil {
			return nil, err
		}
		sqlDB.SetMaxOpenConns(1) // 最大连接数为 1
		sqlDB.SetMaxIdleConns(1) // 最大空闲连接数为 1

		return db, nil
	}

	// 默认使用 MySQL
	logrus.Infof("Opening MySQL database")
	return gorm.Open(mysql.Open(dsn), config)
}

// GetPluginDB 获取Plugin数据库连接
func (m *Manager) GetPluginDB() *gorm.DB {
	return m.pluginDB
}

// GetPluginDBOrError 获取Plugin数据库连接，如果未配置则返回错误
func (m *Manager) GetPluginDBOrError() (*gorm.DB, error) {
	if m.pluginDB == nil {
		return nil, fmt.Errorf("plugin database not configured, please set PLUGIN_DB_DSN or database connection parameters")
	}
	return m.pluginDB, nil
}

// MustGetPluginDB 获取Plugin数据库连接，如果未配置则panic（仅用于初始化阶段）
func (m *Manager) MustGetPluginDB() *gorm.DB {
	if m.pluginDB == nil {
		panic("plugin database not configured, please set PLUGIN_DB_DSN or database connection parameters")
	}
	return m.pluginDB
}

// GetConsoleDB 获取Console数据库连接
func (m *Manager) GetConsoleDB() *gorm.DB {
	return m.consoleDB
}

// GetRegionDB 获取Region数据库连接
func (m *Manager) GetRegionDB() *gorm.DB {
	return m.regionDB
}

// GetConsoleDSN 获取Console数据库DSN
func (m *Manager) GetConsoleDSN() string {
	return m.consoleDSN
}

// GetRegionDSN 获取Region数据库DSN
func (m *Manager) GetRegionDSN() string {
	return m.regionDSN
}

// CheckTable 检查并自动创建/迁移表
func (m *Manager) CheckTable() error {
	if m.pluginDB == nil {
		return fmt.Errorf("plugin database not connected")
	}

	var checkErr error
	m.initOnce.Do(func() {
		// 判断是否是 MySQL 数据库
		dbType := m.pluginDB.Dialector.Name()
		isMySQL := dbType == "mysql"
		logrus.Infof("Starting database table migration (%s)...", dbType)

		for _, model := range m.models {
			tableName := model.TableName()

			// 检查表是否存在
			if !m.pluginDB.Migrator().HasTable(model) {
				// 创建表
				db := m.pluginDB
				// 只有 MySQL 才设置表选项（SQLite 不支持）
				if isMySQL {
					db = db.Set("gorm:table_options", "ENGINE=InnoDB DEFAULT CHARSET=utf8mb4")
				}
				if err := db.AutoMigrate(model); err != nil {
					logrus.Errorf("Failed to create table %s: %v", tableName, err)
					checkErr = fmt.Errorf("failed to create table %s: %w", tableName, err)
					return
				}
				logrus.Infof("✓ Created table: %s", tableName)
			} else {
				// 表已存在，执行迁移
				if err := m.pluginDB.AutoMigrate(model); err != nil {
					logrus.Errorf("Failed to migrate table %s: %v", tableName, err)
					checkErr = fmt.Errorf("failed to migrate table %s: %w", tableName, err)
					return
				}
				logrus.Infof("✓ Migrated table: %s", tableName)
			}
		}

		// 初始化默认数据
		logrus.Info("Initializing default data...")
		if err := m.initializeDefaultData(); err != nil {
			logrus.Errorf("Failed to initialize default data: %v", err)
			checkErr = fmt.Errorf("failed to initialize default data: %w", err)
			return
		}
		logrus.Info("✓ Database initialization completed successfully")
	})

	return checkErr
}

// initializeDefaultData 初始化默认数据
func (m *Manager) initializeDefaultData() error {
	dbType := m.pluginDB.Dialector.Name()
	logrus.Infof("Initializing default data for %s database...", dbType)

	// 检查是否已存在存储配置
	var count int64
	if err := m.pluginDB.Model(&models.S3Storage{}).Count(&count).Error; err != nil {
		return fmt.Errorf("failed to count s3 storage records: %w", err)
	}

	// 如果已有记录，跳过初始化
	if count > 0 {
		logrus.Infof("S3Storage table already has %d records, skip default data initialization", count)
		return nil
	}

	// 创建默认的本地存储配置
	logrus.Info("Initializing default local storage configuration...")

	// 加密 secret key
	encryptedSecret, err := m.encrypt("admin1234")
	if err != nil {
		return fmt.Errorf("failed to encrypt default secret key: %w", err)
	}

	defaultStorage := &models.S3Storage{
		StorageID:   uuid.New().String()[:32],
		StorageName: "本地存储",
		Endpoint:    "http://minio-service.rbd-system.svc.cluster.local:9000",
		Bucket:      "rainbond-backups",
		AccessKey:   "admin",
		SecretKey:   encryptedSecret,
		Region:      "",
		IsDefault:   true,
		IsSystem:    true,
		Enabled:     true,
	}

	logrus.Infof("Creating default storage record with ID: %s", defaultStorage.StorageID)
	if err := m.pluginDB.Create(defaultStorage).Error; err != nil {
		return fmt.Errorf("failed to create default storage in %s: %w", dbType, err)
	}

	logrus.Infof("✓ Successfully created default local storage configuration: %s (DB: %s)", defaultStorage.StorageName, dbType)

	// 尝试在MinIO中创建bucket
	if err := m.createBucketIfNotExists(defaultStorage.Endpoint, defaultStorage.Bucket, defaultStorage.AccessKey, "admin1234", defaultStorage.Region); err != nil {
		logrus.Warnf("Failed to auto-create bucket '%s' for default storage: %v", defaultStorage.Bucket, err)
		logrus.Warn("Please manually create the bucket in MinIO before using backup functionality")
		// 不返回错误，允许服务启动，但记录警告
	} else {
		logrus.Infof("Bucket '%s' is ready for default storage", defaultStorage.Bucket)
	}

	return nil
}

// encrypt 使用AES-256-GCM加密
func (m *Manager) encrypt(plaintext string) (string, error) {
	block, err := aes.NewCipher(m.encryptionKey)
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
func (m *Manager) decrypt(ciphertext string) (string, error) {
	data, err := base64.StdEncoding.DecodeString(ciphertext)
	if err != nil {
		return "", err
	}

	block, err := aes.NewCipher(m.encryptionKey)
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

// createBucketIfNotExists 创建bucket（如果不存在）
func (m *Manager) createBucketIfNotExists(endpoint, bucket, accessKey, secretKey, region string) error {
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
		return fmt.Errorf("failed to create S3 client: %w", err)
	}

	// 检查bucket是否存在
	exists, err := s3Client.BucketExists()
	if err != nil {
		return fmt.Errorf("failed to check bucket existence: %w", err)
	}

	// 如果bucket不存在，创建它
	if !exists {
		logrus.Infof("Bucket '%s' does not exist, creating it...", bucket)
		if err := s3Client.CreateBucket(); err != nil {
			return fmt.Errorf("failed to create bucket: %w", err)
		}
		logrus.Infof("Successfully created bucket: %s", bucket)
	} else {
		logrus.Infof("Bucket '%s' already exists", bucket)
	}

	return nil
}

// Close 关闭数据库连接
func (m *Manager) Close() error {
	if m.pluginDB != nil {
		sqlDB, err := m.pluginDB.DB()
		if err == nil {
			sqlDB.Close()
		}
	}
	if m.consoleDB != nil {
		sqlDB, err := m.consoleDB.DB()
		if err == nil {
			sqlDB.Close()
		}
	}
	if m.regionDB != nil {
		sqlDB, err := m.regionDB.DB()
		if err == nil {
			sqlDB.Close()
		}
	}
	return nil
}
