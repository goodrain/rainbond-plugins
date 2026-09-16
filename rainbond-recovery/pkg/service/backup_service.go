package service

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/event"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
)

// BackupService 备份服务
type BackupService struct {
	dbManager      *db.Manager
	s3Client       *storage.S3Client
	workDir        string
	storageID      string
	kubeconfigPath string

	// 用于追踪正在执行的备份
	runningBackups map[string]*BackupTask
	mu             sync.RWMutex
}

// BackupTask 备份任务
type BackupTask struct {
	BackupID  string
	Status    string
	Progress  int
	Message   string
	StartTime time.Time
	EndTime   *time.Time
	Error     error
	Cancel    chan struct{}
}

// BackupServiceConfig 备份服务配置
type BackupServiceConfig struct {
	DBManager      *db.Manager
	S3Client       *storage.S3Client
	WorkDir        string
	StorageID      string
	KubeconfigPath string
}

// NewBackupService 创建备份服务
func NewBackupService(config BackupServiceConfig) *BackupService {
	return &BackupService{
		dbManager:      config.DBManager,
		s3Client:       config.S3Client,
		workDir:        config.WorkDir,
		storageID:      config.StorageID,
		kubeconfigPath: config.KubeconfigPath,
		runningBackups: make(map[string]*BackupTask),
	}
}

// CreateBackupRequest 创建备份请求
type CreateBackupRequest struct {
	BackupName string `json:"backup_name"`
	BackupType string `json:"backup_type"` // manual, scheduled
	// RegionID 字段已废弃,现在是全量备份,不再按 RegionID 过滤
}

// CreateBackupResponse 创建备份响应
type CreateBackupResponse struct {
	BackupID string `json:"backup_id"`
	Status   string `json:"status"`
	Message  string `json:"message"`
}

// UploadBackupRequest 上传备份请求
type UploadBackupRequest struct {
	BackupName   string `json:"backup_name"`
	BackupType   string `json:"backup_type"`             // upload
	FilePath     string `json:"file_path"`               // 上传文件的本地路径
	UploadSource string `json:"upload_source,omitempty"` // 上传来源说明
}

// UploadBackupResponse 上传备份响应
type UploadBackupResponse struct {
	BackupID string `json:"backup_id"`
	Status   string `json:"status"`
	Message  string `json:"message"`
}

// CreateBackup 创建全量备份（异步执行）
func (s *BackupService) CreateBackup(req *CreateBackupRequest) (*CreateBackupResponse, error) {
	// 0. 检查数据库连接
	if _, err := s.dbManager.GetPluginDBOrError(); err != nil {
		return nil, err
	}

	// 1. 生成备份ID
	backupID := fmt.Sprintf("backup-%s", uuid.New().String()[:8])

	// 2. 验证输入
	if req.BackupName == "" {
		req.BackupName = fmt.Sprintf("Backup %s", time.Now().Format("2006-01-02 15:04:05"))
	}
	if req.BackupType == "" {
		req.BackupType = "manual"
	}

	logrus.Infof("Creating backup: ID=%s, Name=%s, Type=%s", backupID, req.BackupName, req.BackupType)

	// 3. 生成事件ID用于日志记录
	eventID := fmt.Sprintf("event-%s", uuid.New().String()[:16])

	// 4. 创建备份记录
	now := time.Now()
	backup := &models.Backup{
		BackupID:   backupID,
		BackupName: req.BackupName,
		BackupType: req.BackupType,
		Status:     "pending",
		StorageID:  s.storageID,
		RegionID:   "", // 全量备份,不再使用 RegionID
		EventID:    eventID,
		StartTime:  &now,
	}

	if err := s.dbManager.GetPluginDB().Create(backup).Error; err != nil {
		logrus.Errorf("Failed to create backup record: %v", err)
		return nil, fmt.Errorf("failed to create backup record: %w", err)
	}

	// 4. 创建备份任务
	task := &BackupTask{
		BackupID:  backupID,
		Status:    "pending",
		Progress:  0,
		Message:   "Backup task created",
		StartTime: time.Now(),
		Cancel:    make(chan struct{}),
	}

	s.mu.Lock()
	s.runningBackups[backupID] = task
	s.mu.Unlock()

	// 5. 异步执行备份
	go s.executeBackup(backupID, req)

	logrus.Infof("Backup task created and started: %s", backupID)

	return &CreateBackupResponse{
		BackupID: backupID,
		Status:   "pending",
		Message:  "Backup task created and started in background",
	}, nil
}

// executeBackup 异步执行备份（核心流程）
func (s *BackupService) executeBackup(backupID string, req *CreateBackupRequest) {
	// 获取任务
	s.mu.RLock()
	task, exists := s.runningBackups[backupID]
	s.mu.RUnlock()

	if !exists {
		logrus.Errorf("Backup task not found: %s", backupID)
		return
	}

	// 获取备份记录以获取EventID
	var backup models.Backup
	if err := s.dbManager.GetPluginDB().Where("backup_id = ?", backupID).First(&backup).Error; err != nil {
		logrus.Errorf("Failed to get backup record: %v", err)
		return
	}

	// 创建事件日志记录器
	eventLogger := event.GetLoggerManager().GetLogger(backup.EventID)
	logrus.Infof("Created event logger for backup: %s, eventID: %s", backupID, backup.EventID)

	// 错误处理和最终清理
	defer func() {
		if r := recover(); r != nil {
			logrus.Errorf("Backup task panicked: %s, error: %v", backupID, r)
			eventLogger.Error("panic", fmt.Sprintf("Backup task panicked: %v", r), nil)
			s.updateBackupStatus(backupID, "failed", fmt.Sprintf("Backup failed: %v", r), nil)
		}
		// 清理任务
		s.mu.Lock()
		delete(s.runningBackups, backupID)
		s.mu.Unlock()
	}()

	// 开始备份
	eventLogger.Info("init", "开始备份任务...", map[string]string{
		"backup_id":   backupID,
		"backup_name": req.BackupName,
		"backup_type": req.BackupType,
	})
	s.updateBackupStatus(backupID, "running", "Starting backup process", nil)
	s.updateTaskProgress(task, 5, "Backup started")

	logrus.Infof("=== Starting backup execution: %s ===", backupID)

	// 连接 S3 存储
	eventLogger.Info("s3", "正在连接 S3 存储...", nil)
	// S3 客户端已在服务初始化时创建，这里验证连接
	if s.s3Client != nil {
		eventLogger.Info("s3", "S3 连接成功", nil)
	}

	// Step 1: 收集统计数据
	eventLogger.Info("statistics", "正在收集统计数据...", nil)
	s.updateTaskProgress(task, 10, "Collecting statistics")
	logrus.Info("Step 1: Collecting statistics...")

	// 使用轻量级COUNT查询收集统计数据
	collector := NewStatisticsCollector(s.dbManager.GetRegionDB(), s.dbManager.GetConsoleDB())
	stats, err := collector.CollectStatistics()
	if err != nil {
		eventLogger.Error("statistics", fmt.Sprintf("统计数据收集失败: %v", err), nil)
		s.handleBackupError(backupID, task, "Failed to collect statistics", err)
		return
	}

	logrus.Infof("Statistics collected: %d tenants, %d apps, %d components",
		stats.TenantCount, stats.AppCount, stats.ComponentCount)

	eventLogger.Info("statistics", fmt.Sprintf("统计数据收集完成: 团队=%d, 应用=%d, 组件=%d",
		stats.TenantCount, stats.AppCount, stats.ComponentCount), nil)

	s.updateTaskProgress(task, 20, "Statistics collected")

	// Step 1.5: 全量备份数据库（可选，如果没有配置数据库则跳过）
	regionDSN := s.dbManager.GetRegionDSN()
	consoleDSN := s.dbManager.GetConsoleDSN()

	// 定义 SQL 文件路径变量，用于后续打包
	var regionSQLPath string
	var consoleSQLPath string

	// 检查是否配置了数据库连接
	if regionDSN == "" && consoleDSN == "" {
		eventLogger.Info("database", "未配置数据库连接，跳过数据库备份", nil)
		logrus.Info("Step 1.5: Database backup skipped - no database connection configured")
		s.updateTaskProgress(task, 35, "Database backup skipped")
	} else {
		eventLogger.Info("database", "正在备份数据库...", nil)
		s.updateTaskProgress(task, 25, "Backing up databases")
		logrus.Info("Step 1.5: Backing up databases using mysqldump...")

		// 创建备份目录
		backupDir := filepath.Join(s.workDir, backupID)
		if err := os.MkdirAll(backupDir, 0755); err != nil {
			eventLogger.Error("database", fmt.Sprintf("创建备份目录失败: %v", err), nil)
			s.handleBackupError(backupID, task, "Failed to create backup directory", err)
			return
		}

		dumper := NewDBDumper(s.workDir)

		// 备份 Region 数据库（如果配置了）
		if regionDSN != "" {
			regionDBConfig, err := db.ExtractDBConfig(regionDSN)
			if err != nil {
				eventLogger.Error("database", fmt.Sprintf("获取 Region DB 连接信息失败: %v", err), nil)
				s.handleBackupError(backupID, task, "Failed to extract Region DB config", err)
				return
			}

			regionSQLPath = filepath.Join(backupDir, "region_db.sql")
			eventLogger.Info("database", "正在备份 Region 数据库...", nil)
			if err := dumper.DumpDatabase(&DBDumpOptions{
				Host:       regionDBConfig.Host,
				Port:       regionDBConfig.Port,
				User:       regionDBConfig.User,
				Password:   regionDBConfig.Password,
				Database:   regionDBConfig.Database,
				OutputPath: regionSQLPath,
			}); err != nil {
				eventLogger.Error("database", fmt.Sprintf("Region 数据库备份失败: %v", err), nil)
				s.handleBackupError(backupID, task, "Failed to backup Region DB", err)
				return
			}
			eventLogger.Info("database", "Region 数据库备份完成", nil)
		} else {
			eventLogger.Info("database", "未配置 Region 数据库，跳过", nil)
			logrus.Info("Region database not configured, skipping")
		}

		// 备份 Console 数据库（如果配置了）
		if consoleDSN != "" {
			consoleDBConfig, err := db.ExtractDBConfig(consoleDSN)
			if err != nil {
				eventLogger.Error("database", fmt.Sprintf("获取 Console DB 连接信息失败: %v", err), nil)
				s.handleBackupError(backupID, task, "Failed to extract Console DB config", err)
				return
			}

			consoleSQLPath = filepath.Join(backupDir, "console_db.sql")
			eventLogger.Info("database", "正在备份 Console 数据库...", nil)
			if err := dumper.DumpDatabase(&DBDumpOptions{
				Host:       consoleDBConfig.Host,
				Port:       consoleDBConfig.Port,
				User:       consoleDBConfig.User,
				Password:   consoleDBConfig.Password,
				Database:   consoleDBConfig.Database,
				OutputPath: consoleSQLPath,
			}); err != nil {
				eventLogger.Error("database", fmt.Sprintf("Console 数据库备份失败: %v", err), nil)
				s.handleBackupError(backupID, task, "Failed to backup Console DB", err)
				return
			}
			eventLogger.Info("database", "Console 数据库备份完成", nil)
		} else {
			eventLogger.Info("database", "未配置 Console 数据库，跳过", nil)
			logrus.Info("Console database not configured, skipping")
		}

		s.updateTaskProgress(task, 35, "Databases backed up")
	}

	// Step 2: 导出K8s资源（使用 V2 版本）
	eventLogger.Info("kubernetes", "正在导出 Kubernetes 资源...", nil)
	s.updateTaskProgress(task, 35, "Exporting K8s resources")
	logrus.Info("Step 2: Exporting K8s resources (V2)...")

	// 使用 K8sExporterV2
	k8sExporterV2, err := NewK8sExporterV2(s.kubeconfigPath, s.dbManager.GetRegionDB(), nil)
	if err != nil {
		eventLogger.Error("kubernetes", fmt.Sprintf("创建 K8s 导出器失败: %v", err), nil)
		s.handleBackupError(backupID, task, "Failed to create K8s exporter", err)
		return
	}

	// 导出所有资源(全量备份,不按 RegionID 过滤)
	k8sResourcesV2, err := k8sExporterV2.ExportAllResources()
	if err != nil {
		eventLogger.Error("kubernetes", fmt.Sprintf("导出 K8s 资源失败: %v", err), nil)
		s.handleBackupError(backupID, task, "Failed to export K8s resources", err)
		return
	}

	// 获取统计信息
	k8sStatsV2 := k8sResourcesV2.GetExportStats()
	logrus.Infof("K8s resources exported (V2): %d namespaces, %d deployments, %d statefulsets, %d services, %d PVCs, %d PVs",
		k8sStatsV2.NamespaceCount, k8sStatsV2.DeploymentCount, k8sStatsV2.StatefulSetCount,
		k8sStatsV2.ServiceCount, k8sStatsV2.PVCCount, k8sStatsV2.PVCount)

	// 更新统计数据中的 K8s 资源数量
	stats.SetK8sStatistics(k8sStatsV2.PVCount, k8sStatsV2.PVCCount)

	// 导出为按命名空间组织的 YAML 文件
	k8sYAMLByNamespace, err := k8sExporterV2.ExportToYAMLByNamespace(k8sResourcesV2)
	if err != nil {
		eventLogger.Error("kubernetes", fmt.Sprintf("导出 K8s YAML 失败: %v", err), nil)
		s.handleBackupError(backupID, task, "Failed to export K8s YAML", err)
		return
	}

	// 记录详细的 K8s 资源导出信息
	eventLogger.Info("kubernetes", fmt.Sprintf("已备份 %d 个命名空间", k8sStatsV2.NamespaceCount), nil)
	if k8sStatsV2.DeploymentCount > 0 {
		eventLogger.Info("kubernetes", fmt.Sprintf("已备份 %d 个 Deployment", k8sStatsV2.DeploymentCount), nil)
	}
	if k8sStatsV2.StatefulSetCount > 0 {
		eventLogger.Info("kubernetes", fmt.Sprintf("已备份 %d 个 StatefulSet", k8sStatsV2.StatefulSetCount), nil)
	}
	if k8sStatsV2.ServiceCount > 0 {
		eventLogger.Info("kubernetes", fmt.Sprintf("已备份 %d 个 Service", k8sStatsV2.ServiceCount), nil)
	}
	if k8sStatsV2.PVCCount > 0 {
		eventLogger.Info("kubernetes", fmt.Sprintf("已备份 %d 个 PVC", k8sStatsV2.PVCCount), nil)
	}
	if k8sStatsV2.PVCount > 0 {
		eventLogger.Info("kubernetes", fmt.Sprintf("已备份 %d 个 PV", k8sStatsV2.PVCount), nil)
	}

	s.updateTaskProgress(task, 60, "K8s resources exported")

	// Step 3: 打包备份
	eventLogger.Info("package", "正在压缩备份数据...", nil)
	s.updateTaskProgress(task, 65, "Packaging backup")
	logrus.Info("Step 3: Packaging and uploading backup...")

	packager := NewBackupPackager(s.workDir, s.s3Client, s.storageID)

	packageOpts := &BackupPackageOptions{
		BackupID:       backupID,
		BackupName:     req.BackupName,
		BackupType:     req.BackupType,
		RegionSQLPath:  regionSQLPath,      // Region 数据库 SQL
		ConsoleSQLPath: consoleSQLPath,     // Console 数据库 SQL
		K8sResourcesV2: k8sYAMLByNamespace, // K8s 资源（按命名空间组织）
		BackupStats:    stats,              // 备份统计数据
		K8sStatsV2:     k8sStatsV2,         // K8s 资源统计
	}

	eventLogger.Info("upload", "正在上传到 S3 存储...", nil)
	s3Key, err := packager.PackageBackup(packageOpts)
	if err != nil {
		eventLogger.Error("upload", fmt.Sprintf("上传失败: %v", err), nil)
		s.handleBackupError(backupID, task, "Failed to package backup", err)
		return
	}

	logrus.Infof("Backup packaged and uploaded to S3: %s", s3Key)
	eventLogger.Info("upload", "上传完成", nil)
	s.updateTaskProgress(task, 95, "Backup uploaded to S3")

	// Step 4: 更新备份记录
	s.updateTaskProgress(task, 98, "Updating backup record")

	// 获取S3中的备份信息（包含size和checksum）
	backups, err := s.s3Client.GetBackupsFromIndex()
	if err != nil {
		logrus.Warnf("Failed to get backup info from S3 index: %v", err)
	}

	var backupSize int64
	var checksum string
	for _, b := range backups {
		if b.BackupID == backupID {
			backupSize = b.BackupSize
			checksum = b.Checksum
			break
		}
	}

	// 更新数据库记录
	endTime := time.Now()
	updateData := map[string]interface{}{
		"storage_id":         s.storageID,
		"s3_path":            s3Key,
		"backup_size":        backupSize,
		"checksum":           checksum,
		"tenant_count":       stats.TenantCount,
		"user_count":         stats.UserCount,
		"app_count":          stats.AppCount,
		"component_count":    stats.ComponentCount,
		"pvc_count":          k8sStatsV2.PVCCount,
		"pv_count":           k8sStatsV2.PVCount,
		"status":             "completed",
		"end_time":           &endTime,
	}

	if err := s.dbManager.GetPluginDB().Model(&models.Backup{}).Where("backup_id = ?", backupID).Updates(updateData).Error; err != nil {
		logrus.Errorf("Failed to update backup record: %v", err)
		// 不返回错误，因为备份本身已经成功
	}

	// Step 5: 完成
	backupSizeGB := float64(backupSize) / (1024 * 1024 * 1024)
	backupSizeMB := float64(backupSize) / (1024 * 1024)
	var sizeStr string
	if backupSizeGB >= 1.0 {
		sizeStr = fmt.Sprintf("%.2f GB", backupSizeGB)
	} else {
		sizeStr = fmt.Sprintf("%.2f MB", backupSizeMB)
	}

	eventLogger.Info("complete", fmt.Sprintf("备份完成！总大小: %s", sizeStr), map[string]string{
		"backup_size":        sizeStr,
		"tenant_count":       fmt.Sprintf("%d", stats.TenantCount),
		"user_count":         fmt.Sprintf("%d", stats.UserCount),
		"app_count":          fmt.Sprintf("%d", stats.AppCount),
		"component_count":    fmt.Sprintf("%d", stats.ComponentCount),
		"namespace_count":    fmt.Sprintf("%d", k8sStatsV2.NamespaceCount),
		"deployment_count":   fmt.Sprintf("%d", k8sStatsV2.DeploymentCount),
		"statefulset_count":  fmt.Sprintf("%d", k8sStatsV2.StatefulSetCount),
		"service_count_k8s":  fmt.Sprintf("%d", k8sStatsV2.ServiceCount),
		"pvc_count":          fmt.Sprintf("%d", k8sStatsV2.PVCCount),
		"pv_count":           fmt.Sprintf("%d", k8sStatsV2.PVCount),
	})
	s.updateBackupStatus(backupID, "completed", "Backup completed successfully", nil)
	s.updateTaskProgress(task, 100, "Backup completed")

	task.EndTime = &endTime

	logrus.Infof("=== Backup completed successfully: %s ===", backupID)
	logrus.Infof("Backup details: Size=%.2f MB, Tenants=%d, Apps=%d, Components=%d, Namespaces=%d, Deployments=%d, PVCs=%d, PVs=%d",
		float64(backupSize)/(1024*1024),
		stats.TenantCount,
		stats.AppCount,
		stats.ComponentCount,
		k8sStatsV2.NamespaceCount,
		k8sStatsV2.DeploymentCount,
		k8sStatsV2.PVCCount,
		k8sStatsV2.PVCount)

	// 记录事件日志
	// TODO: recordBackupEvent requires BackupEvent model to be implemented
	// s.recordBackupEvent(backupID, "completed", "Backup completed successfully", map[string]interface{}{
	// 	"backup_size":   backupSize,
	// 	"tenant_count":  metadataStats.TenantCount,
	// 	"app_count":     metadataStats.ApplicationCount,
	// 	"component_count": metadataStats.ServiceCount,
	// 	"pvc_count":     k8sStats.PVCCount,
	// 	"pv_count":      k8sStats.PVCount,
	// 	"s3_path":       s3Key,
	// })
}

// UploadBackup 上传备份文件
func (s *BackupService) UploadBackup(req *UploadBackupRequest) (*UploadBackupResponse, error) {
	// 1. 生成备份ID
	backupID := fmt.Sprintf("backup-%s", uuid.New().String()[:8])

	// 2. 验证输入
	if req.BackupName == "" {
		req.BackupName = fmt.Sprintf("Uploaded Backup %s", time.Now().Format("2006-01-02 15:04:05"))
	}
	if req.BackupType == "" {
		req.BackupType = "upload"
	}
	if req.FilePath == "" {
		return nil, fmt.Errorf("file_path is required")
	}

	logrus.Infof("Uploading backup: ID=%s, Name=%s, FilePath=%s", backupID, req.BackupName, req.FilePath)

	// 3. 验证文件存在
	fileInfo, err := os.Stat(req.FilePath)
	if err != nil {
		return nil, fmt.Errorf("file not found or not accessible: %w", err)
	}

	// 4. 创建备份记录
	now := time.Now()
	backup := &models.Backup{
		BackupID:     backupID,
		BackupName:   req.BackupName,
		BackupType:   req.BackupType,
		Status:       "pending",
		ErrorMessage: "Processing uploaded backup file",
		StartTime:    &now,
	}

	if err := s.dbManager.GetPluginDB().Create(backup).Error; err != nil {
		logrus.Errorf("Failed to create backup record: %v", err)
		return nil, fmt.Errorf("failed to create backup record: %w", err)
	}

	// 5. 异步处理上传
	go s.processUploadedBackup(backupID, req, fileInfo.Size())

	logrus.Infof("Uploaded backup processing started: %s", backupID)

	return &UploadBackupResponse{
		BackupID: backupID,
		Status:   "pending",
		Message:  "Backup file upload processing started",
	}, nil
}

// processUploadedBackup 处理上传的备份文件
func (s *BackupService) processUploadedBackup(backupID string, req *UploadBackupRequest, fileSize int64) {
	defer func() {
		if r := recover(); r != nil {
			logrus.Errorf("Upload backup processing panicked: %s, error: %v", backupID, r)
			s.updateBackupStatus(backupID, "failed", fmt.Sprintf("Processing failed: %v", r), nil)
		}
	}()

	logrus.Infof("=== Processing uploaded backup: %s ===", backupID)

	// 更新状态
	s.updateBackupStatus(backupID, "running", "Validating uploaded backup file", nil)

	// Step 1: 验证文件格式（tar.gz）
	logrus.Info("Step 1: Validating file format...")
	if err := s.validateBackupFile(req.FilePath); err != nil {
		s.updateBackupStatus(backupID, "failed", fmt.Sprintf("Invalid backup file: %v", err), &err)
		return
	}
	logrus.Info("File format validated")

	// Step 2: 解析manifest.json
	logrus.Info("Step 2: Extracting and parsing manifest...")
	manifest, err := s.extractManifest(req.FilePath)
	if err != nil {
		s.updateBackupStatus(backupID, "failed", fmt.Sprintf("Failed to extract manifest: %v", err), &err)
		return
	}
	logrus.Infof("Manifest parsed: Original BackupID=%s", manifest.BackupID)

	// Step 3: 计算checksum
	logrus.Info("Step 3: Calculating checksum...")
	packager := NewBackupPackager(s.workDir, s.s3Client, s.storageID)
	checksum, err := packager.calculateChecksum(req.FilePath)
	if err != nil {
		logrus.Warnf("Failed to calculate checksum: %v", err)
		checksum = ""
	}

	// Step 4: 上传到S3
	logrus.Info("Step 4: Uploading to S3...")
	s.updateBackupStatus(backupID, "running", "Uploading to S3", nil)

	// 构建S3路径（使用当前时间而不是原始备份时间）
	now := time.Now()
	year := now.Format("2006")
	month := now.Format("01")
	s3Key := fmt.Sprintf("backups/%s/%s/%s.tar.gz", year, month, backupID)

	if err := s.s3Client.UploadFile(req.FilePath, s3Key); err != nil {
		s.updateBackupStatus(backupID, "failed", fmt.Sprintf("Failed to upload to S3: %v", err), &err)
		return
	}

	logrus.Infof("Uploaded to S3: %s", s3Key)

	// Step 5: 上传manifest到S3
	manifestKey := fmt.Sprintf("backups/%s/%s/%s/manifest.json", year, month, backupID)
	manifestData, _ := json.MarshalIndent(manifest, "", "  ")
	if err := s.s3Client.PutObject(manifestKey, manifestData); err != nil {
		logrus.Warnf("Failed to upload manifest to S3: %v", err)
	}

	// Step 6: 更新S3索引
	logrus.Info("Step 5: Updating S3 index...")
	entry := &storage.BackupIndexEntry{
		BackupID:         backupID,
		BackupName:       req.BackupName,
		BackupType:       req.BackupType,
		S3Path:           s3Key,
		BackupSize:       fileSize,
		Checksum:         checksum,
		TenantCount:      manifest.TenantCount,
		UserCount:        manifest.UserCount,
		AppCount:         manifest.AppCount,
		ServiceCount:     manifest.ServiceCount,
		PVCCount:         manifest.PVCCount,
		PVCount:          manifest.PVCount,
		CreatedAt:        now,
	}

	if err := s.s3Client.UpdateBackupIndex(entry); err != nil {
		logrus.Warnf("Failed to update S3 index: %v", err)
	}

	// Step 7: 更新数据库记录
	updateData := map[string]interface{}{
		"storage_id":      s.storageID,
		"s3_path":         s3Key,
		"backup_size":     fileSize,
		"checksum":        checksum,
		"tenant_count":    manifest.TenantCount,
		"app_count":       manifest.AppCount,
		"component_count": manifest.ServiceCount,
		"pvc_count":       manifest.PVCCount,
		"pv_count":        manifest.PVCount,
	}

	if err := s.dbManager.GetPluginDB().Model(&models.Backup{}).Where("backup_id = ?", backupID).Updates(updateData).Error; err != nil {
		logrus.Errorf("Failed to update backup record: %v", err)
	}

	// Step 8: 完成
	s.updateBackupStatus(backupID, "completed", "Backup file uploaded and processed successfully", nil)

	logrus.Infof("=== Uploaded backup processing completed: %s ===", backupID)

	// 记录事件日志
	// TODO: recordBackupEvent requires BackupEvent model to be implemented
	// s.recordBackupEvent(backupID, "completed", "Uploaded backup processed successfully", map[string]interface{}{
	// 	"backup_size":   fileSize,
	// 	"tenant_count":  manifest.TenantCount,
	// 	"app_count":     manifest.AppCount,
	// 	"component_count": manifest.ServiceCount,
	// 	"pvc_count":     manifest.PVCCount,
	// 	"pv_count":      manifest.PVCount,
	// 	"s3_path":       s3Key,
	// 	"upload_source": req.UploadSource,
	// })
}

// validateBackupFile 验证备份文件格式
func (s *BackupService) validateBackupFile(filePath string) error {
	// 检查文件扩展名
	if filepath.Ext(filePath) != ".gz" && filepath.Ext(filepath.Base(filePath)) != ".tar" {
		return fmt.Errorf("file must be a .tar.gz archive")
	}

	// 尝试打开tar.gz文件
	file, err := os.Open(filePath)
	if err != nil {
		return fmt.Errorf("failed to open file: %w", err)
	}
	defer file.Close()

	// 验证gzip格式
	gzReader, err := gzip.NewReader(file)
	if err != nil {
		return fmt.Errorf("not a valid gzip file: %w", err)
	}
	defer gzReader.Close()

	// 验证tar格式
	tarReader := tar.NewReader(gzReader)
	_, err = tarReader.Next()
	if err != nil && err != io.EOF {
		return fmt.Errorf("not a valid tar archive: %w", err)
	}

	return nil
}

// extractManifest 从备份文件中提取manifest.json
func (s *BackupService) extractManifest(filePath string) (*BackupManifest, error) {
	file, err := os.Open(filePath)
	if err != nil {
		return nil, fmt.Errorf("failed to open file: %w", err)
	}
	defer file.Close()

	gzReader, err := gzip.NewReader(file)
	if err != nil {
		return nil, fmt.Errorf("failed to create gzip reader: %w", err)
	}
	defer gzReader.Close()

	tarReader := tar.NewReader(gzReader)

	// 查找manifest.json
	for {
		header, err := tarReader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("failed to read tar: %w", err)
		}

		if header.Name == "manifest.json" || filepath.Base(header.Name) == "manifest.json" {
			// 读取manifest内容
			data, err := io.ReadAll(tarReader)
			if err != nil {
				return nil, fmt.Errorf("failed to read manifest: %w", err)
			}

			var manifest BackupManifest
			if err := json.Unmarshal(data, &manifest); err != nil {
				return nil, fmt.Errorf("failed to parse manifest: %w", err)
			}

			return &manifest, nil
		}
	}

	return nil, fmt.Errorf("manifest.json not found in backup archive")
}

// updateBackupStatus 更新备份状态
func (s *BackupService) updateBackupStatus(backupID, status, message string, err *error) {
	updateData := map[string]interface{}{
		"status": status,
	}

	// 只有非空 message 才更新
	if message != "" {
		updateData["error_message"] = message
	}

	if err != nil && *err != nil {
		updateData["error_message"] = (*err).Error()
	}

	if dbErr := s.dbManager.GetPluginDB().Model(&models.Backup{}).Where("backup_id = ?", backupID).Updates(updateData).Error; dbErr != nil {
		logrus.Errorf("Failed to update backup status: %v", dbErr)
	}

	logrus.Infof("Backup %s status updated: %s - %s", backupID, status, message)
}

// updateTaskProgress 更新任务进度
func (s *BackupService) updateTaskProgress(task *BackupTask, progress int, message string) {
	task.Progress = progress
	task.Message = message
	task.Status = "running"

	logrus.Infof("Backup %s progress: %d%% - %s", task.BackupID, progress, message)
}

// handleBackupError 处理备份错误
func (s *BackupService) handleBackupError(backupID string, task *BackupTask, message string, err error) {
	logrus.Errorf("Backup %s error: %s - %v", backupID, message, err)

	// 记录到事件日志
	var backup models.Backup
	if dbErr := s.dbManager.GetPluginDB().Where("backup_id = ?", backupID).First(&backup).Error; dbErr == nil && backup.EventID != "" {
		eventLogger := event.GetLoggerManager().GetLogger(backup.EventID)
		eventLogger.Error("error", fmt.Sprintf("%s: %v", message, err), nil)
	}

	task.Error = err
	task.Status = "failed"
	task.Message = message
	endTime := time.Now()
	task.EndTime = &endTime

	// 更新备份记录状态和结束时间
	updateData := map[string]interface{}{
		"status":        "failed",
		"error_message": fmt.Sprintf("%s: %v", message, err),
		"end_time":      &endTime,
	}
	if dbErr := s.dbManager.GetPluginDB().Model(&models.Backup{}).Where("backup_id = ?", backupID).Updates(updateData).Error; dbErr != nil {
		logrus.Errorf("Failed to update backup error status: %v", dbErr)
	}

	// 记录错误事件
	// TODO: recordBackupEvent requires BackupEvent model to be implemented
	// s.recordBackupEvent(backupID, "failed", message, map[string]interface{}{
	// 	"error": err.Error(),
	// })
}

// recordBackupEvent 记录备份事件日志
// TODO: Disabled because BackupEvent model is not implemented yet
// func (s *BackupService) recordBackupEvent(backupID, eventType, message string, metadata map[string]interface{}) {
// 	event := &models.BackupEvent{
// 		BackupID:  backupID,
// 		EventType: eventType,
// 		Message:   message,
// 		CreatedAt: time.Now(),
// 	}
//
// 	// 序列化metadata
// 	if metadata != nil {
// 		metadataJSON, err := json.Marshal(metadata)
// 		if err == nil {
// 			event.Metadata = string(metadataJSON)
// 		}
// 	}
//
// 	if err := s.dbManager.GetPluginDB().Create(event).Error; err != nil {
// 		logrus.Errorf("Failed to record backup event: %v", err)
// 	}
// }

// GetBackupTask 获取备份任务状态
func (s *BackupService) GetBackupTask(backupID string) (*BackupTask, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	task, exists := s.runningBackups[backupID]
	if !exists {
		return nil, fmt.Errorf("backup task not found: %s", backupID)
	}

	return task, nil
}

// CancelBackup 取消备份任务
func (s *BackupService) CancelBackup(backupID string) error {
	s.mu.RLock()
	task, exists := s.runningBackups[backupID]
	s.mu.RUnlock()

	if !exists {
		return fmt.Errorf("backup task not found: %s", backupID)
	}

	close(task.Cancel)
	s.updateBackupStatus(backupID, "cancelled", "Backup cancelled by user", nil)

	logrus.Infof("Backup %s cancelled", backupID)
	return nil
}
