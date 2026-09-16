package schedule

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/dao"
	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/robfig/cron/v3"
	"github.com/sirupsen/logrus"
)

// ScheduleManager 定时备份管理器（单例）
type ScheduleManager struct {
	cron           *cron.Cron
	dbManager      *db.Manager
	storageDao     dao.S3StorageDao
	configPath     string
	kubeconfigPath string
	encryptionKey  []byte
	workDir        string
	schedules      map[string]*ScheduleConfig // storage_id -> config
	mu             sync.RWMutex
	ctx            context.Context
	cancel         context.CancelFunc
	once           sync.Once
	started        bool // cron是否已启动
}

// ScheduleConfig 定时备份配置
type ScheduleConfig struct {
	StorageID string `json:"storage_id"` // 存储ID
	CronExpr  string `json:"cron_expr"`  // Cron表达式
	Enabled   bool   `json:"enabled"`    // 是否启用
	EntryID   cron.EntryID `json:"-"` // Cron任务ID（不持久化）
}

// ScheduleConfigs 配置文件结构
type ScheduleConfigs struct {
	Schedules []*ScheduleConfig `json:"schedules"`
	UpdatedAt time.Time         `json:"updated_at"`
}

var (
	instance *ScheduleManager
	onceMgr  sync.Once
)

// ManagerConfig 管理器配置
type ManagerConfig struct {
	DBManager      *db.Manager
	StorageDao     dao.S3StorageDao
	ConfigPath     string // 配置文件路径
	KubeconfigPath string
	EncryptionKey  []byte
	WorkDir        string // 备份工作目录，如 /data/backups/work
}

// GetScheduleManager 获取定时备份管理器单例
func GetScheduleManager(config ManagerConfig) *ScheduleManager {
	onceMgr.Do(func() {
		ctx, cancel := context.WithCancel(context.Background())

		instance = &ScheduleManager{
			cron:           cron.New(cron.WithSeconds()), // 支持秒级精度
			dbManager:      config.DBManager,
			storageDao:     config.StorageDao,
			configPath:     config.ConfigPath,
			kubeconfigPath: config.KubeconfigPath,
			encryptionKey:  config.EncryptionKey,
			workDir:        config.WorkDir,
			schedules:      make(map[string]*ScheduleConfig),
			ctx:            ctx,
			cancel:         cancel,
		}

		logrus.Info("ScheduleManager singleton created")
	})

	return instance
}

// StopIfExists 停止管理器（如果存在）
func StopIfExists() error {
	if instance == nil {
		logrus.Info("ScheduleManager was never initialized, nothing to stop")
		return nil
	}
	return instance.Stop()
}

// Start 启动定时备份管理器
func (m *ScheduleManager) Start() error {
	logrus.Info("Starting ScheduleManager...")

	// 1. 从数据库加载配置
	if err := m.loadSchedulesFromDB(); err != nil {
		logrus.Warnf("Failed to load schedules from database: %v", err)
	}

	// 2. 从配置文件加载配置（如果存在，会覆盖数据库配置）
	if m.configPath != "" {
		if err := m.LoadConfigFromFile(); err != nil {
			logrus.Warnf("Failed to load config from file: %v (will use database config)", err)
		}
	}

	// 3. 注册所有启用的定时任务
	for storageID, config := range m.schedules {
		if config.Enabled {
			if err := m.registerSchedule(storageID, config); err != nil {
				logrus.Errorf("Failed to register schedule for storage %s: %v", storageID, err)
			}
		}
	}

	// 4. 启动cron
	m.cron.Start()
	m.started = true

	logrus.Infof("ScheduleManager started with %d active schedules", len(m.cron.Entries()))

	return nil
}

// EnsureStarted 确保cron调度器已启动（如果未启动则启动它）
func (m *ScheduleManager) EnsureStarted() error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.started {
		// 已经启动，无需重复启动
		return nil
	}

	logrus.Info("Cron not started yet, starting it now...")

	// 启动cron
	m.cron.Start()
	m.started = true

	logrus.Infof("Cron started with %d active schedules", len(m.cron.Entries()))

	return nil
}

// Stop 停止定时备份管理器（优雅关闭）
func (m *ScheduleManager) Stop() error {
	logrus.Info("Stopping ScheduleManager...")

	m.once.Do(func() {
		// 1. 取消上下文（停止所有后台任务）
		m.cancel()

		// 2. 停止cron调度器
		ctx := m.cron.Stop()
		m.started = false

		// 3. 等待所有正在运行的任务完成（最多等待30秒）
		select {
		case <-ctx.Done():
			logrus.Info("All scheduled tasks finished")
		case <-time.After(30 * time.Second):
			logrus.Warn("Timeout waiting for scheduled tasks to finish")
		}

		// 4. 持久化配置
		if m.configPath != "" {
			if err := m.SaveConfigToFile(); err != nil {
				logrus.Errorf("Failed to save config on shutdown: %v", err)
			}
		}
	})

	logrus.Info("ScheduleManager stopped")
	return nil
}

// AddSchedule 添加定时备份配置
func (m *ScheduleManager) AddSchedule(storageID, cronExpr string, enabled bool) error {
	return m.addScheduleInternal(storageID, cronExpr, enabled, true)
}

// AddScheduleWithoutPersist 添加定时备份配置（不持久化到数据库，用于 API 层已经保存过的场景）
func (m *ScheduleManager) AddScheduleWithoutPersist(storageID, cronExpr string, enabled bool) error {
	return m.addScheduleInternal(storageID, cronExpr, enabled, false)
}

// addScheduleInternal 添加定时备份配置的内部实现
func (m *ScheduleManager) addScheduleInternal(storageID, cronExpr string, enabled bool, persistToDB bool) error {
	// 1. 验证cron表达式（在持锁前验证，减少持锁时间）
	parser := cron.NewParser(cron.Second | cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow | cron.Descriptor)
	if _, err := parser.Parse(cronExpr); err != nil {
		return fmt.Errorf("invalid cron expression: %w", err)
	}

	// 2. 检查 dbManager 是否已初始化
	if m.dbManager == nil {
		return fmt.Errorf("schedule manager not properly initialized: dbManager is nil")
	}

	// 3. 检查storage是否存在（在持锁前检查，减少持锁时间）
	pluginDB, err := m.dbManager.GetPluginDBOrError()
	if err != nil {
		return err
	}

	var storage models.S3Storage
	if err := pluginDB.Where("storage_id = ?", storageID).First(&storage).Error; err != nil {
		return fmt.Errorf("storage not found: %w", err)
	}

	// 4. 创建配置
	config := &ScheduleConfig{
		StorageID: storageID,
		CronExpr:  cronExpr,
		Enabled:   enabled,
	}

	// 5. 持有锁，更新内存状态并注册 cron
	m.mu.Lock()
	// 如果已存在，先移除旧的 cron entry
	if oldConfig, exists := m.schedules[storageID]; exists {
		if oldConfig.EntryID != 0 {
			logrus.Infof("Removing old cron entry %d for storage %s", oldConfig.EntryID, storageID)
			m.cron.Remove(oldConfig.EntryID)
		}
	}

	// 如果启用，注册到cron
	if enabled {
		logrus.Infof("Registering cron job for storage %s with expression: %s", storageID, cronExpr)
		if err := m.registerSchedule(storageID, config); err != nil {
			m.mu.Unlock()
			return fmt.Errorf("failed to register schedule: %w", err)
		}
		logrus.Infof("Cron job registered with EntryID: %d", config.EntryID)
	}

	// 保存到内存
	m.schedules[storageID] = config
	m.mu.Unlock()

	// 7. 持久化到数据库（在持锁后执行，避免长时间持锁）
	if persistToDB {
		if err := m.saveScheduleToDB(config); err != nil {
			logrus.Errorf("Failed to save schedule to database: %v", err)
		}
	}

	// 8. 持久化到文件（在持锁后执行，避免长时间持锁）
	if m.configPath != "" {
		if err := m.SaveConfigToFile(); err != nil {
			logrus.Errorf("Failed to save config to file: %v", err)
		}
	}

	logrus.Infof("Schedule added for storage %s: %s (enabled: %v)", storageID, cronExpr, enabled)

	return nil
}

// RemoveSchedule 移除定时备份配置
func (m *ScheduleManager) RemoveSchedule(storageID string) error {
	return m.removeScheduleInternal(storageID, true)
}

// RemoveScheduleWithoutPersist 移除定时备份配置（不持久化到数据库，用于 API 层已经删除过的场景）
func (m *ScheduleManager) RemoveScheduleWithoutPersist(storageID string) error {
	return m.removeScheduleInternal(storageID, false)
}

// removeScheduleInternal 移除定时备份配置的内部实现
func (m *ScheduleManager) removeScheduleInternal(storageID string, persistToDB bool) error {
	logrus.Infof("Removing schedule for storage: %s (persistToDB: %v)", storageID, persistToDB)

	// 1. 持有锁，更新内存状态并移除 cron
	m.mu.Lock()
	config, exists := m.schedules[storageID]
	if !exists {
		m.mu.Unlock()
		logrus.Warnf("Schedule not found in memory for storage: %s", storageID)
		return fmt.Errorf("schedule not found for storage: %s", storageID)
	}

	// 从cron移除
	if config.EntryID != 0 {
		logrus.Infof("Removing cron entry %d for storage %s", config.EntryID, storageID)
		m.cron.Remove(config.EntryID)
	}

	// 从内存移除
	delete(m.schedules, storageID)
	m.mu.Unlock()

	// 2. 从数据库删除（在持锁后执行，避免长时间持锁）
	if persistToDB && m.dbManager != nil {
		logrus.Infof("Deleting schedule from database for storage: %s", storageID)
		if err := m.dbManager.GetPluginDB().Where("storage_id = ?", storageID).Delete(&models.ScheduleConfig{}).Error; err != nil {
			logrus.Errorf("Failed to delete schedule from database: %v", err)
		}
	}

	// 3. 持久化到文件（在持锁后执行，避免长时间持锁）
	if m.configPath != "" {
		logrus.Infof("Saving config to file after removing schedule")
		if err := m.SaveConfigToFile(); err != nil {
			logrus.Errorf("Failed to save config to file: %v", err)
		}
	}

	logrus.Infof("Schedule removed for storage %s", storageID)

	return nil
}

// EnableSchedule 启用定时备份
func (m *ScheduleManager) EnableSchedule(storageID string) error {
	logrus.Infof("Enabling schedule for storage: %s", storageID)

	// 1. 持有锁，更新内存状态并注册 cron
	m.mu.Lock()
	config, exists := m.schedules[storageID]
	if !exists {
		m.mu.Unlock()
		return fmt.Errorf("schedule not found for storage: %s", storageID)
	}

	if config.Enabled {
		m.mu.Unlock()
		logrus.Infof("Schedule already enabled for storage: %s", storageID)
		return nil // 已经启用
	}

	// 注册到cron
	logrus.Infof("Registering cron job for storage: %s", storageID)
	if err := m.registerSchedule(storageID, config); err != nil {
		m.mu.Unlock()
		return fmt.Errorf("failed to register schedule: %w", err)
	}

	// 更新状态
	config.Enabled = true
	m.mu.Unlock()

	// 2. 持久化（在持锁后执行，避免长时间持锁）
	logrus.Infof("Saving schedule to database for storage: %s", storageID)
	if err := m.saveScheduleToDB(config); err != nil {
		logrus.Errorf("Failed to save schedule to database: %v", err)
	}

	if m.configPath != "" {
		logrus.Info("Saving config to file")
		if err := m.SaveConfigToFile(); err != nil {
			logrus.Errorf("Failed to save config to file: %v", err)
		}
	}

	logrus.Infof("Schedule enabled for storage %s", storageID)

	return nil
}

// DisableSchedule 禁用定时备份
func (m *ScheduleManager) DisableSchedule(storageID string) error {
	logrus.Infof("Disabling schedule for storage: %s", storageID)

	// 1. 持有锁，更新内存状态并移除 cron
	m.mu.Lock()
	config, exists := m.schedules[storageID]
	if !exists {
		m.mu.Unlock()
		return fmt.Errorf("schedule not found for storage: %s", storageID)
	}

	if !config.Enabled {
		m.mu.Unlock()
		logrus.Infof("Schedule already disabled for storage: %s", storageID)
		return nil // 已经禁用
	}

	// 从cron移除
	if config.EntryID != 0 {
		logrus.Infof("Removing cron entry %d for storage %s", config.EntryID, storageID)
		m.cron.Remove(config.EntryID)
		config.EntryID = 0
	}

	// 更新状态
	config.Enabled = false
	m.mu.Unlock()

	// 2. 持久化（在持锁后执行，避免长时间持锁）
	logrus.Infof("Saving schedule to database for storage: %s", storageID)
	if err := m.saveScheduleToDB(config); err != nil {
		logrus.Errorf("Failed to save schedule to database: %v", err)
	}

	if m.configPath != "" {
		logrus.Info("Saving config to file")
		if err := m.SaveConfigToFile(); err != nil {
			logrus.Errorf("Failed to save config to file: %v", err)
		}
	}

	logrus.Infof("Schedule disabled for storage %s", storageID)

	return nil
}

// ListSchedules 列出所有定时备份配置
func (m *ScheduleManager) ListSchedules() []*ScheduleConfig {
	m.mu.RLock()
	defer m.mu.RUnlock()

	schedules := make([]*ScheduleConfig, 0, len(m.schedules))
	for _, config := range m.schedules {
		schedules = append(schedules, config)
	}

	return schedules
}

// GetSchedule 获取指定的定时备份配置
func (m *ScheduleManager) GetSchedule(storageID string) (*ScheduleConfig, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	config, exists := m.schedules[storageID]
	if !exists {
		return nil, fmt.Errorf("schedule not found for storage: %s", storageID)
	}

	return config, nil
}

// registerSchedule 注册定时任务到cron
func (m *ScheduleManager) registerSchedule(storageID string, config *ScheduleConfig) error {
	// 创建备份任务
	job := func() {
		logrus.Infof("[Schedule] Executing scheduled backup for storage: %s", storageID)

		// 1. 获取存储配置
		s3Storage, err := m.storageDao.GetByStorageID(storageID)
		if err != nil {
			logrus.Errorf("[Schedule] Failed to get storage config for %s: %v", storageID, err)
			return
		}

		if !s3Storage.Enabled {
			logrus.Warnf("[Schedule] Storage %s is disabled, skipping backup", storageID)
			return
		}

		// 2. 动态创建 S3 客户端
		s3Client, err := m.createS3Client(s3Storage)
		if err != nil {
			logrus.Errorf("[Schedule] Failed to create S3 client for %s: %v", storageID, err)
			return
		}

		// 3. 动态创建 BackupService
		backupService := service.NewBackupService(service.BackupServiceConfig{
			DBManager:      m.dbManager,
			S3Client:       s3Client,
			WorkDir:        m.workDir,
			StorageID:      storageID,
			KubeconfigPath: m.kubeconfigPath,
		})

		// 4. 执行全量备份
		backupName := fmt.Sprintf("scheduled-%s", time.Now().Format("20060102-150405"))
		req := &service.CreateBackupRequest{
			BackupName: backupName,
			BackupType: "scheduled",
		}

		resp, err := backupService.CreateBackup(req)
		if err != nil {
			logrus.Errorf("[Schedule] Scheduled backup failed for storage %s: %v", storageID, err)
			return
		}

		logrus.Infof("[Schedule] Scheduled backup created: %s (ID: %s)", backupName, resp.BackupID)
	}

	// 注册到cron
	entryID, err := m.cron.AddFunc(config.CronExpr, job)
	if err != nil {
		return fmt.Errorf("failed to add cron job: %w", err)
	}

	config.EntryID = entryID

	logrus.Infof("Cron job registered for storage %s: %s (EntryID: %d)", storageID, config.CronExpr, entryID)

	return nil
}

// createS3Client 动态创建S3客户端
func (m *ScheduleManager) createS3Client(s3Storage *models.S3Storage) (*storage.S3Client, error) {
	// 解密SecretKey
	secretKey, err := m.decryptSecretKey(s3Storage.SecretKey)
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
func (m *ScheduleManager) decryptSecretKey(encryptedKey string) (string, error) {
	// 如果加密密钥为空，直接返回（假设是明文）
	if len(m.encryptionKey) == 0 {
		return encryptedKey, nil
	}

	// Base64解码
	ciphertext, err := base64.StdEncoding.DecodeString(encryptedKey)
	if err != nil {
		// 如果解码失败，可能是明文，直接返回
		return encryptedKey, nil
	}

	// AES-GCM解密
	block, err := aes.NewCipher(m.encryptionKey)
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

// LoadConfigFromFile 从配置文件加载配置
func (m *ScheduleManager) LoadConfigFromFile() error {
	logrus.Infof("Loading schedule config from file: %s", m.configPath)

	// 检查文件是否存在
	if _, err := os.Stat(m.configPath); os.IsNotExist(err) {
		logrus.Info("Config file does not exist, will create on first save")
		return nil
	}

	// 读取文件
	data, err := os.ReadFile(m.configPath)
	if err != nil {
		return fmt.Errorf("failed to read config file: %w", err)
	}

	// 解析JSON
	var configs ScheduleConfigs
	if err := json.Unmarshal(data, &configs); err != nil {
		return fmt.Errorf("failed to parse config JSON: %w", err)
	}

	// 加载配置
	m.mu.Lock()
	defer m.mu.Unlock()

	for _, config := range configs.Schedules {
		m.schedules[config.StorageID] = config
	}

	logrus.Infof("Loaded %d schedules from config file", len(configs.Schedules))

	return nil
}

// SaveConfigToFile 保存配置到文件
func (m *ScheduleManager) SaveConfigToFile() error {
	logrus.Infof("Saving schedule config to file: %s", m.configPath)

	m.mu.RLock()
	schedules := make([]*ScheduleConfig, 0, len(m.schedules))
	for _, config := range m.schedules {
		schedules = append(schedules, config)
	}
	m.mu.RUnlock()

	// 构建配置结构
	configs := ScheduleConfigs{
		Schedules: schedules,
		UpdatedAt: time.Now(),
	}

	// 序列化为JSON
	data, err := json.MarshalIndent(configs, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to marshal config: %w", err)
	}

	// 确保目录存在
	dir := filepath.Dir(m.configPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("failed to create config directory: %w", err)
	}

	// 写入文件
	if err := os.WriteFile(m.configPath, data, 0644); err != nil {
		return fmt.Errorf("failed to write config file: %w", err)
	}

	logrus.Infof("Saved %d schedules to config file", len(schedules))

	return nil
}

// loadSchedulesFromDB 从数据库加载配置
func (m *ScheduleManager) loadSchedulesFromDB() error {
	if m.dbManager == nil {
		return fmt.Errorf("dbManager is nil, cannot load schedules from database")
	}

	var scheduleConfigs []*models.ScheduleConfig
	if err := m.dbManager.GetPluginDB().Find(&scheduleConfigs).Error; err != nil {
		return fmt.Errorf("failed to load schedules from database: %w", err)
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	for _, dbConfig := range scheduleConfigs {
		m.schedules[dbConfig.StorageID] = &ScheduleConfig{
			StorageID: dbConfig.StorageID,
			CronExpr:  dbConfig.CronExpr,
			Enabled:   dbConfig.Enabled,
		}
	}

	logrus.Infof("Loaded %d schedules from database", len(scheduleConfigs))

	return nil
}

// saveScheduleToDB 保存配置到数据库
func (m *ScheduleManager) saveScheduleToDB(config *ScheduleConfig) error {
	if m.dbManager == nil {
		return fmt.Errorf("dbManager is nil, cannot save schedule to database")
	}

	dbConfig := &models.ScheduleConfig{
		StorageID: config.StorageID,
		CronExpr:  config.CronExpr,
		Enabled:   config.Enabled,
	}

	// Upsert: 如果存在则更新，不存在则创建
	result := m.dbManager.GetPluginDB().Where("storage_id = ?", config.StorageID).
		Assign(dbConfig).
		FirstOrCreate(dbConfig)

	if result.Error != nil {
		return fmt.Errorf("failed to save schedule to database: %w", result.Error)
	}

	return nil
}

// GetNextRunTime 获取下次执行时间
func (m *ScheduleManager) GetNextRunTime(storageID string) (*time.Time, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	config, exists := m.schedules[storageID]
	if !exists {
		return nil, fmt.Errorf("schedule not found for storage: %s", storageID)
	}

	if !config.Enabled || config.EntryID == 0 {
		return nil, nil // 未启用或未注册
	}

	// 从cron获取下次执行时间
	entry := m.cron.Entry(config.EntryID)
	if entry.ID == 0 {
		return nil, fmt.Errorf("cron entry not found")
	}

	nextRun := entry.Next
	return &nextRun, nil
}
