package service

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/event"
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
	"gorm.io/driver/mysql"
	"gorm.io/gorm"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"sigs.k8s.io/yaml"
)

// RestoreService 恢复服务
type RestoreService struct {
	dbManager      *db.Manager
	s3Client       *storage.S3Client // 默认S3客户端（可选，会根据备份动态创建）
	workDir        string
	uploadDir      string
	activeRestores map[string]*RestoreProgress // restore_id -> progress
	mu             sync.RWMutex
	encryptionKey  []byte // 用于解密S3存储配置的SecretKey
}

// RestoreServiceConfig 恢复服务配置
type RestoreServiceConfig struct {
	DBManager     *db.Manager
	S3Client      *storage.S3Client // 可选，会根据备份动态创建
	WorkDir       string
	UploadDir     string
	EncryptionKey []byte // 用于解密S3存储配置
}

// NewRestoreService 创建恢复服务
func NewRestoreService(config RestoreServiceConfig) *RestoreService {
	return &RestoreService{
		dbManager:      config.DBManager,
		s3Client:       config.S3Client,
		workDir:        config.WorkDir,
		uploadDir:      config.UploadDir,
		encryptionKey:  config.EncryptionKey,
		activeRestores: make(map[string]*RestoreProgress),
	}
}

// RestoreProgress 恢复进度
type RestoreProgress struct {
	RestoreID         string    `json:"restore_id"`
	BackupID          string    `json:"backup_id"`
	Status            string    `json:"status"` // pending/running/completed/failed
	CurrentStep       string     `json:"current_step"`
	TotalSteps        int        `json:"total_steps"`
	CompletedSteps    int        `json:"completed_steps"`
	StartTime         *time.Time `json:"start_time,omitempty"`
	EndTime           *time.Time `json:"end_time,omitempty"`
	ErrorMessage      string     `json:"error_message"`
	StepDetails       []string  `json:"step_details"`
	MetadataRestored  bool      `json:"metadata_restored"`
	K8sRestored       bool      `json:"k8s_restored"`
	TenantsRestored   int       `json:"tenants_restored"`
	AppsRestored      int       `json:"apps_restored"`
	ComponentsRestored int      `json:"components_restored"`
	PVsRestored       int       `json:"pvs_restored"`
	PVCsRestored      int       `json:"pvcs_restored"`
}

// CreateRestoreRequest 创建恢复请求
type CreateRestoreRequest struct {
	BackupID string `json:"backup_id"` // 备份ID
}

// CreateRestoreResponse 创建恢复响应
type CreateRestoreResponse struct {
	RestoreID string `json:"restore_id"`
	Status    string `json:"status"`
	Message   string `json:"message"`
}

// BackupContent 备份内容
type BackupContent struct {
	Manifest       *BackupManifest   // manifest.json 内容
	RegionDBSQL    string            // Region 数据库 SQL 文件路径
	ConsoleDBSQL   string            // Console 数据库 SQL 文件路径
	K8sResourcesV2 map[string][]byte // K8s 资源 YAML（按命名空间）
	BackupPath     string            // 解压后的备份目录
	SourcePath     string            // 原始备份文件路径
	Checksum       string            // 实际计算的 checksum
}

// DownloadAndParseBackupRequest 下载并解析备份请求
type DownloadAndParseBackupRequest struct {
	BackupID string `json:"backup_id"` // 备份ID
}

// DownloadAndParseBackup 从S3下载备份并解析
func (s *RestoreService) DownloadAndParseBackup(req *DownloadAndParseBackupRequest) (*BackupContent, error) {
	logrus.Infof("Downloading and parsing backup from S3: %s", req.BackupID)

	// 1. 从数据库获取备份信息
	var backup models.Backup
	if err := s.dbManager.GetPluginDB().Where("backup_id = ?", req.BackupID).First(&backup).Error; err != nil {
		return nil, fmt.Errorf("failed to get backup info: %w", err)
	}

	if backup.S3Path == "" {
		return nil, fmt.Errorf("backup has no S3 path")
	}

	logrus.Infof("Backup S3 path: %s", backup.S3Path)

	// 2. 创建S3客户端（根据备份的存储配置动态创建）
	s3Client, err := s.createS3ClientForBackup(&backup)
	if err != nil {
		return nil, fmt.Errorf("failed to create S3 client: %w", err)
	}

	// 3. 下载备份文件
	downloadPath := filepath.Join(s.workDir, fmt.Sprintf("%s.tar.gz", req.BackupID))

	// 确保工作目录存在
	if err := os.MkdirAll(s.workDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create work directory: %w", err)
	}

	logrus.Infof("Downloading backup to: %s", downloadPath)

	if err := s3Client.DownloadFile(backup.S3Path, downloadPath); err != nil {
		return nil, fmt.Errorf("failed to download backup from S3: %w", err)
	}

	logrus.Info("Backup downloaded successfully")

	// 3. 解析备份
	content, err := s.ParseLocalBackup(downloadPath)
	if err != nil {
		// 清理下载的文件
		os.Remove(downloadPath)
		return nil, fmt.Errorf("failed to parse backup: %w", err)
	}

	// 4. 验证备份完整性（如果有checksum）
	// TODO: Backup model doesn't have Checksum field yet
	// if backup.Checksum != "" {
	// 	if content.Checksum != backup.Checksum {
	// 		// 清理文件
	// 		os.Remove(downloadPath)
	// 		os.RemoveAll(content.BackupPath)
	// 		return nil, fmt.Errorf("backup integrity check failed: checksum mismatch (expected: %s, got: %s)",
	// 			backup.Checksum, content.Checksum)
	// 	}
	// 	logrus.Info("✓ Backup integrity verified")
	// }
	logrus.Info("✓ Backup downloaded successfully (checksum verification skipped)")

	logrus.Infof("Backup parsed successfully: %s", req.BackupID)

	return content, nil
}

// ParseLocalBackup 解析本地备份文件
func (s *RestoreService) ParseLocalBackup(backupFilePath string) (*BackupContent, error) {
	logrus.Infof("Parsing local backup file: %s", backupFilePath)

	// 1. 验证文件存在
	if _, err := os.Stat(backupFilePath); err != nil {
		return nil, fmt.Errorf("backup file not found: %w", err)
	}

	// 2. 验证文件格式
	if err := s.validateBackupFormat(backupFilePath); err != nil {
		return nil, fmt.Errorf("invalid backup format: %w", err)
	}

	logrus.Info("Backup file format validated")

	// 3. 计算 checksum
	checksum, err := s.calculateChecksum(backupFilePath)
	if err != nil {
		return nil, fmt.Errorf("failed to calculate checksum: %w", err)
	}

	logrus.Infof("Calculated checksum: %s", checksum)

	// 4. 解压备份文件
	extractPath, err := s.extractBackupArchive(backupFilePath)
	if err != nil {
		return nil, fmt.Errorf("failed to extract backup: %w", err)
	}

	logrus.Infof("Backup extracted to: %s", extractPath)

	// 5. 解析备份内容
	content, err := s.parseBackupContent(extractPath)
	if err != nil {
		// 清理解压的文件
		os.RemoveAll(extractPath)
		return nil, fmt.Errorf("failed to parse backup content: %w", err)
	}

	content.BackupPath = extractPath
	content.SourcePath = backupFilePath
	content.Checksum = checksum

	logrus.Info("Backup content parsed successfully")

	return content, nil
}

// validateBackupFormat 验证备份文件格式
func (s *RestoreService) validateBackupFormat(filePath string) error {
	// 检查文件扩展名
	if !strings.HasSuffix(filePath, ".tar.gz") && !strings.HasSuffix(filePath, ".tgz") && !strings.HasSuffix(filePath, ".gz") {
		return fmt.Errorf("file must be a .tar.gz, .tgz or .gz archive")
	}

	// 尝试打开文件
	file, err := os.Open(filePath)
	if err != nil {
		return fmt.Errorf("failed to open file: %w", err)
	}
	defer file.Close()

	// 验证 gzip 格式
	gzReader, err := gzip.NewReader(file)
	if err != nil {
		return fmt.Errorf("not a valid gzip file: %w", err)
	}
	defer gzReader.Close()

	// 验证 tar 格式
	tarReader := tar.NewReader(gzReader)
	_, err = tarReader.Next()
	if err != nil && err != io.EOF {
		return fmt.Errorf("not a valid tar archive: %w", err)
	}

	return nil
}

// calculateChecksum 计算文件 SHA256 校验和
func (s *RestoreService) calculateChecksum(filePath string) (string, error) {
	file, err := os.Open(filePath)
	if err != nil {
		return "", fmt.Errorf("failed to open file: %w", err)
	}
	defer file.Close()

	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", fmt.Errorf("failed to calculate hash: %w", err)
	}

	checksum := hex.EncodeToString(hash.Sum(nil))
	return checksum, nil
}

// extractBackupArchive 解压备份归档文件
func (s *RestoreService) extractBackupArchive(archivePath string) (string, error) {
	// 创建解压目录
	baseDir := filepath.Dir(archivePath)
	baseName := strings.TrimSuffix(filepath.Base(archivePath), ".tar.gz")
	baseName = strings.TrimSuffix(baseName, ".tgz")
	baseName = strings.TrimSuffix(baseName, ".gz")
	extractPath := filepath.Join(baseDir, baseName+"_extracted")

	// 删除已存在的解压目录
	os.RemoveAll(extractPath)

	// 创建解压目录
	if err := os.MkdirAll(extractPath, 0755); err != nil {
		return "", fmt.Errorf("failed to create extract directory: %w", err)
	}

	// 打开归档文件
	file, err := os.Open(archivePath)
	if err != nil {
		return "", fmt.Errorf("failed to open archive: %w", err)
	}
	defer file.Close()

	// 创建 gzip reader
	gzReader, err := gzip.NewReader(file)
	if err != nil {
		return "", fmt.Errorf("failed to create gzip reader: %w", err)
	}
	defer gzReader.Close()

	// 创建 tar reader
	tarReader := tar.NewReader(gzReader)

	// 解压所有文件
	for {
		header, err := tarReader.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", fmt.Errorf("failed to read tar header: %w", err)
		}

		// 构建目标路径
		targetPath := filepath.Join(extractPath, header.Name)

		// 确保路径在解压目录内（防止路径穿越攻击）
		if !strings.HasPrefix(targetPath, filepath.Clean(extractPath)+string(os.PathSeparator)) &&
			targetPath != filepath.Clean(extractPath) {
			return "", fmt.Errorf("illegal file path in archive: %s", header.Name)
		}

		switch header.Typeflag {
		case tar.TypeDir:
			// 创建目录
			if err := os.MkdirAll(targetPath, 0755); err != nil {
				return "", fmt.Errorf("failed to create directory: %w", err)
			}

		case tar.TypeReg:
			// 创建文件
			// 确保父目录存在
			if err := os.MkdirAll(filepath.Dir(targetPath), 0755); err != nil {
				return "", fmt.Errorf("failed to create parent directory: %w", err)
			}

			// 创建文件
			outFile, err := os.Create(targetPath)
			if err != nil {
				return "", fmt.Errorf("failed to create file: %w", err)
			}

			// 复制内容
			if _, err := io.Copy(outFile, tarReader); err != nil {
				outFile.Close()
				return "", fmt.Errorf("failed to write file: %w", err)
			}
			outFile.Close()

		default:
			logrus.Warnf("Skipping unsupported file type: %s (type: %c)", header.Name, header.Typeflag)
		}
	}

	return extractPath, nil
}

// parseBackupContent 解析备份内容
func (s *RestoreService) parseBackupContent(backupPath string) (*BackupContent, error) {
	content := &BackupContent{}

	// 1. 解析 manifest.json
	manifestPath := filepath.Join(backupPath, "manifest.json")
	if _, err := os.Stat(manifestPath); err != nil {
		return nil, fmt.Errorf("manifest.json not found: %w", err)
	}

	manifestData, err := os.ReadFile(manifestPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read manifest.json: %w", err)
	}

	var manifest BackupManifest
	if err := json.Unmarshal(manifestData, &manifest); err != nil {
		return nil, fmt.Errorf("failed to parse manifest.json: %w", err)
	}

	content.Manifest = &manifest
	logrus.Infof("✓ Manifest parsed: Version=%s, BackupID=%s", manifest.Version, manifest.BackupID)

	// 2. 读取数据库 SQL 文件
	regionSQLPath := filepath.Join(backupPath, "region_db.sql")
	consoleSQLPath := filepath.Join(backupPath, "console_db.sql")

	if _, err := os.Stat(regionSQLPath); err == nil {
		content.RegionDBSQL = regionSQLPath
		logrus.Infof("✓ Region DB SQL found: %s", regionSQLPath)
	} else {
		logrus.Warn("region_db.sql not found")
	}

	if _, err := os.Stat(consoleSQLPath); err == nil {
		content.ConsoleDBSQL = consoleSQLPath
		logrus.Infof("✓ Console DB SQL found: %s", consoleSQLPath)
	} else {
		logrus.Warn("console_db.sql not found")
	}

	// 3. 读取 K8s 资源（按命名空间组织的多个 YAML 文件）
	k8sDir := filepath.Join(backupPath, "k8s-resources")
	if _, err := os.Stat(k8sDir); err == nil {
		k8sResourcesV2 := make(map[string][]byte)

		// 读取目录下所有 YAML 文件
		entries, err := os.ReadDir(k8sDir)
		if err != nil {
			return nil, fmt.Errorf("failed to read k8s-resources directory: %w", err)
		}

		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".yaml") {
				continue
			}

			yamlPath := filepath.Join(k8sDir, entry.Name())
			yamlContent, err := os.ReadFile(yamlPath)
			if err != nil {
				logrus.Warnf("Failed to read %s: %v", entry.Name(), err)
				continue
			}

			// 文件名即命名空间名（去掉 .yaml 后缀）
			namespace := strings.TrimSuffix(entry.Name(), ".yaml")
			k8sResourcesV2[namespace] = yamlContent
		}

		content.K8sResourcesV2 = k8sResourcesV2
		logrus.Infof("✓ K8s resources read: %d namespace files", len(k8sResourcesV2))
	} else {
		logrus.Warn("k8s-resources directory not found, skipping K8s restore")
	}

	// 4. 验证基本完整性
	if content.Manifest == nil {
		return nil, fmt.Errorf("manifest is required")
	}

	logrus.Info("✓ Backup content validation passed")

	return content, nil
}

// ValidateBackupIntegrity 验证备份完整性
func (s *RestoreService) ValidateBackupIntegrity(content *BackupContent, expectedChecksum string) error {
	if expectedChecksum == "" {
		logrus.Warn("No expected checksum provided, skipping checksum validation")
		return nil
	}

	if content.Checksum == "" {
		return fmt.Errorf("backup checksum not calculated")
	}

	if content.Checksum != expectedChecksum {
		return fmt.Errorf("backup integrity check failed: checksum mismatch (expected: %s, got: %s)",
			expectedChecksum, content.Checksum)
	}

	logrus.Info("✓ Backup integrity verified")
	return nil
}

// CleanupBackupContent 清理备份内容（删除解压的文件）
func (s *RestoreService) CleanupBackupContent(content *BackupContent) error {
	if content.BackupPath != "" {
		logrus.Infof("Cleaning up backup directory: %s", content.BackupPath)
		if err := os.RemoveAll(content.BackupPath); err != nil {
			return fmt.Errorf("failed to remove backup directory: %w", err)
		}
	}

	if content.SourcePath != "" {
		logrus.Infof("Cleaning up source file: %s", content.SourcePath)
		if err := os.Remove(content.SourcePath); err != nil {
			logrus.Warnf("Failed to remove source file: %v", err)
		}
	}

	return nil
}

// GetBackupInfo 获取备份信息（不下载，仅从数据库或S3索引）
func (s *RestoreService) GetBackupInfo(backupID string) (*storage.BackupIndexEntry, error) {
	// 从 S3 索引获取备份信息
	backups, err := s.s3Client.GetBackupsFromIndex()
	if err != nil {
		return nil, fmt.Errorf("failed to get backups from index: %w", err)
	}

	for _, backup := range backups {
		if backup.BackupID == backupID {
			return backup, nil
		}
	}

	return nil, fmt.Errorf("backup not found in index: %s", backupID)
}

// ListAvailableBackups 列出所有可用备份
func (s *RestoreService) ListAvailableBackups() ([]*storage.BackupIndexEntry, error) {
	backups, err := s.s3Client.GetBackupsFromIndex()
	if err != nil {
		return nil, fmt.Errorf("failed to get backups from index: %w", err)
	}

	logrus.Infof("Found %d available backups", len(backups))
	return backups, nil
}

// CreateRestore 创建恢复任务（入口方法）
func (s *RestoreService) CreateRestore(req *CreateRestoreRequest) (*CreateRestoreResponse, error) {
	logrus.Infof("Creating restore task for backup: %s", req.BackupID)

	// 1. 验证备份是否存在
	var backup models.Backup
	if err := s.dbManager.GetPluginDB().Where("backup_id = ?", req.BackupID).First(&backup).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, fmt.Errorf("backup not found: %s", req.BackupID)
		}
		return nil, fmt.Errorf("failed to query backup: %w", err)
	}

	// 验证备份状态
	if backup.Status != "completed" {
		return nil, fmt.Errorf("backup is not in completed status: %s", backup.Status)
	}

	// 2. 生成恢复ID
	restoreID := fmt.Sprintf("restore-%s", uuid.New().String()[:8])

	// 3. 创建恢复任务记录
	now := time.Now()
	restoreTask := &models.RestoreTask{
		RestoreID: restoreID,
		BackupID:  req.BackupID,
		Status:    "pending",
		EventID:   restoreID,
		StartTime: &now,
	}

	if err := s.dbManager.GetPluginDB().Create(restoreTask).Error; err != nil {
		return nil, fmt.Errorf("failed to create restore task: %w", err)
	}

	logrus.Infof("Restore task created: %s", restoreID)

	// 4. 初始化进度跟踪
	progress := &RestoreProgress{
		RestoreID:      restoreID,
		BackupID:       req.BackupID,
		Status:         "pending",
		CurrentStep:    "Initializing",
		TotalSteps:     6, // 下载、解析、数据库恢复、K8s恢复、平台资源、清理
		CompletedSteps: 0,
		StartTime:      &now,
		StepDetails:    []string{},
	}

	s.mu.Lock()
	s.activeRestores[restoreID] = progress
	s.mu.Unlock()

	// 5. 异步执行恢复
	go s.executeRestore(restoreID, req)

	return &CreateRestoreResponse{
		RestoreID: restoreID,
		Status:    "pending",
		Message:   "Restore task created and started",
	}, nil
}

// StartRestoreExecution 触发已创建恢复任务的执行（用于API层已创建记录的情况）
func (s *RestoreService) StartRestoreExecution(restoreID string, req *CreateRestoreRequest) error {
	// 检查数据库连接
	if _, err := s.dbManager.GetPluginDBOrError(); err != nil {
		return err
	}

	logrus.Infof("Starting restore execution for task: %s", restoreID)

	// 验证恢复任务是否存在
	var restoreTask models.RestoreTask
	if err := s.dbManager.GetPluginDB().Where("restore_id = ?", restoreID).First(&restoreTask).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return fmt.Errorf("restore task not found: %s", restoreID)
		}
		return fmt.Errorf("failed to query restore task: %w", err)
	}

	// 验证状态必须是 pending
	if restoreTask.Status != "pending" {
		return fmt.Errorf("restore task is not in pending status: %s", restoreTask.Status)
	}

	// 初始化进度跟踪
	now := time.Now()
	progress := &RestoreProgress{
		RestoreID:      restoreID,
		BackupID:       req.BackupID,
		Status:         "pending",
		CurrentStep:    "Initializing",
		TotalSteps:     6, // 下载、解析、数据库恢复、K8s恢复、平台资源、清理
		CompletedSteps: 0,
		StartTime:      &now,
		StepDetails:    []string{},
	}

	s.mu.Lock()
	s.activeRestores[restoreID] = progress
	s.mu.Unlock()

	// 异步执行恢复
	go s.executeRestore(restoreID, req)

	logrus.Infof("Restore execution started for task: %s", restoreID)
	return nil
}

// executeRestore 异步执行恢复操作
func (s *RestoreService) executeRestore(restoreID string, req *CreateRestoreRequest) {
	logrus.Infof("[%s] Starting restore execution", restoreID)

	// 获取 EventLogger
	logger := event.GetLoggerManager().GetLogger(restoreID)
	logger.Info("start", "开始执行恢复任务", nil)

	// 获取进度对象
	s.mu.RLock()
	progress := s.activeRestores[restoreID]
	s.mu.RUnlock()

	// 更新状态为运行中
	progress.Status = "running"
	s.updateRestoreTaskStatus(restoreID, "running", "")
	logger.Info("status", "任务状态: 运行中", nil)

	// 执行恢复流程（带回滚机制）
	if err := s.performRestore(restoreID, req, progress, logger); err != nil {
		logrus.Errorf("[%s] Restore failed: %v", restoreID, err)
		logger.Error("error", fmt.Sprintf("恢复失败: %v", err), nil)

		// 失败时回滚
		s.rollbackRestore(restoreID, progress, logger)

		// 更新状态为失败
		endTime := time.Now()
		progress.Status = "failed"
		progress.EndTime = &endTime
		progress.ErrorMessage = err.Error()
		s.updateRestoreTaskStatus(restoreID, "failed", err.Error())
		logger.Error("status", "任务状态: 失败", nil)

		return
	}

	// 成功完成
	logrus.Infof("[%s] Restore completed successfully", restoreID)
	endTime := time.Now()
	progress.Status = "completed"
	progress.EndTime = &endTime
	progress.CurrentStep = "Completed"
	s.updateRestoreTaskStatus(restoreID, "completed", "")
	logger.Info("status", "任务状态: 已完成", nil)
	logger.Info("success", "✓ 恢复任务成功完成", nil)
}

// performRestore 执行实际的恢复流程
func (s *RestoreService) performRestore(restoreID string, req *CreateRestoreRequest, progress *RestoreProgress, logger event.EventLogger) error {
	var content *BackupContent
	var backup models.Backup

	// 1. 获取备份信息
	progress.CurrentStep = "加载备份信息"
	progress.StepDetails = append(progress.StepDetails, "从数据库加载备份元数据")
	logger.Info("step", "步骤 1/5: 加载备份信息", nil)

	if err := s.dbManager.GetPluginDB().Where("backup_id = ?", req.BackupID).First(&backup).Error; err != nil {
		return fmt.Errorf("failed to get backup info: %w", err)
	}
	logger.Info("info", fmt.Sprintf("✓ 备份加载成功: %s", backup.BackupName), nil)

	// 2. 根据备份源类型下载或读取备份
	progress.CurrentStep = "下载/加载备份"
	progress.CompletedSteps = 1
	progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("备份源类型: %s", backup.SourceType))
	logger.Info("step", "步骤 2/5: 下载/加载备份文件", nil)

	var err error
	switch backup.SourceType {
	case "s3":
		// 从S3下载
		logrus.Infof("[%s] Downloading backup from S3: %s", restoreID, backup.S3Path)
		progress.StepDetails = append(progress.StepDetails, "从 S3 下载: "+backup.S3Path)
		logger.Info("download", fmt.Sprintf("从 S3 存储下载备份: %s", backup.S3Path), nil)
		content, err = s.DownloadAndParseBackup(&DownloadAndParseBackupRequest{
			BackupID: req.BackupID,
		})
		if err == nil {
			logger.Info("download", "✓ 备份下载完成", nil)
		}
	case "upload":
		// 从本地文件读取
		logrus.Infof("[%s] Loading backup from upload: %s", restoreID, backup.LocalPath)
		progress.StepDetails = append(progress.StepDetails, "从本地上传加载: "+backup.LocalPath)
		logger.Info("load", fmt.Sprintf("从本地加载备份: %s", backup.LocalPath), nil)

		backupPath := backup.LocalPath
		if !filepath.IsAbs(backupPath) {
			backupPath = filepath.Join(s.uploadDir, backupPath)
		}

		content, err = s.ParseLocalBackup(backupPath)
		if err == nil {
			logger.Info("load", "✓ 备份加载完成", nil)
		}
	default:
		return fmt.Errorf("unsupported backup source type: %s", backup.SourceType)
	}

	if err != nil {
		return fmt.Errorf("failed to load backup: %w", err)
	}

	defer s.CleanupBackupContent(content)

	// 3. 恢复数据库
	progress.CurrentStep = "恢复数据库"
	progress.CompletedSteps = 2
	progress.StepDetails = append(progress.StepDetails, "开始恢复数据库")
	logger.Info("step", "步骤 3/5: 恢复数据库", nil)

	// 使用 SQL 导入
	if content.RegionDBSQL != "" || content.ConsoleDBSQL != "" {
		if err := s.restoreDatabases(restoreID, content, req, progress, logger); err != nil {
			return fmt.Errorf("failed to restore databases: %w", err)
		}
		progress.MetadataRestored = true
		logrus.Infof("[%s] Databases restored successfully", restoreID)
		progress.StepDetails = append(progress.StepDetails, "✓ 数据库恢复完成")
		logger.Info("database", "✓ 数据库恢复完成", nil)
	} else {
		return fmt.Errorf("no database SQL files found in backup")
	}

	// 4. 恢复K8s资源
	progress.CurrentStep = "恢复 K8s 资源"
	progress.CompletedSteps = 3
	progress.StepDetails = append(progress.StepDetails, "开始恢复 K8s 资源")
	logger.Info("step", "步骤 4/6: 恢复 Kubernetes 资源", nil)

	if len(content.K8sResourcesV2) > 0 {
		if err := s.restoreK8sResourcesV2(restoreID, content, req, progress, logger); err != nil {
			return fmt.Errorf("failed to restore K8s resources: %w", err)
		}
		progress.K8sRestored = true
		logrus.Infof("[%s] K8s resources restored successfully", restoreID)
		progress.StepDetails = append(progress.StepDetails, "✓ K8s 资源恢复完成")
		logger.Info("k8s", "✓ Kubernetes 资源恢复完成", nil)
	} else {
		logrus.Warnf("[%s] No K8s resources to restore", restoreID)
		progress.StepDetails = append(progress.StepDetails, "⚠ 备份中未找到 K8s 资源")
		logger.Warning("k8s", "⚠ 备份中未找到 Kubernetes 资源", nil)
	}

	// 5. 应用 k8s_resources 表中的平台特殊资源
	progress.CurrentStep = "应用平台特殊资源"
	progress.CompletedSteps = 4
	progress.StepDetails = append(progress.StepDetails, "开始应用 k8s_resources 表资源")
	logger.Info("step", "步骤 5/6: 应用平台特殊资源", nil)

	if err := s.applyK8sResourceTable(restoreID, req, progress, logger); err != nil {
		// k8s_resources 表应用失败不中断恢复流程
		logrus.Warnf("[%s] Failed to apply k8s_resources table: %v", restoreID, err)
		progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("⚠ 平台资源应用警告: %v", err))
		logger.Warning("k8s_table", fmt.Sprintf("⚠ 平台资源应用警告: %v", err), nil)
	} else {
		logrus.Infof("[%s] k8s_resources table applied successfully", restoreID)
		progress.StepDetails = append(progress.StepDetails, "✓ 平台特殊资源应用完成")
		logger.Info("k8s_table", "✓ 平台特殊资源应用完成", nil)
	}

	// 6. 清理
	progress.CurrentStep = "清理"
	progress.CompletedSteps = 5
	progress.StepDetails = append(progress.StepDetails, "清理临时文件")
	logger.Info("step", "步骤 6/6: 清理临时文件", nil)

	logrus.Infof("[%s] Restore completed", restoreID)
	progress.CompletedSteps = 6
	progress.StepDetails = append(progress.StepDetails, "✓ 恢复任务完成")
	logger.Info("cleanup", "✓ 清理完成", nil)

	return nil
}

// restoreDatabases 恢复数据库（V2 - 使用 SQL 导入）
func (s *RestoreService) restoreDatabases(restoreID string, content *BackupContent, req *CreateRestoreRequest, progress *RestoreProgress, logger event.EventLogger) error {
	logrus.Infof("[%s] Restoring databases using SQL import...", restoreID)

	// 创建数据库恢复器
	restorer := NewDBRestorer(s.workDir)

	// 1. 恢复 Region DB
	if content.RegionDBSQL != "" {
		logger.Info("database", "开始恢复 Region 数据库", nil)
		logrus.Infof("[%s] Restoring Region DB from: %s", restoreID, content.RegionDBSQL)

		// 从 DSN 提取数据库连接信息
		regionDBConfig, err := db.ExtractDBConfig(s.dbManager.GetRegionDSN())
		if err != nil {
			logger.Error("database", fmt.Sprintf("Region DB 连接信息提取失败: %v", err), nil)
			return fmt.Errorf("failed to extract region DB config: %w", err)
		}

		// 执行 SQL 导入
		opts := &DBRestoreOptions{
			Host:         regionDBConfig.Host,
			Port:         regionDBConfig.Port,
			User:         regionDBConfig.User,
			Password:     regionDBConfig.Password,
			Database:     regionDBConfig.Database,
			SQLFilePath:  content.RegionDBSQL,
			DropDatabase: true, // 全量覆盖模式
		}

		if err := restorer.RestoreDatabase(opts); err != nil {
			logger.Error("database", fmt.Sprintf("Region DB 恢复失败: %v", err), nil)
			return fmt.Errorf("failed to restore region database: %w", err)
		}

		logger.Info("database", "✓ Region 数据库恢复完成", nil)
		logrus.Infof("[%s] Region DB restored successfully", restoreID)
	}

	// 2. 恢复 Console DB
	if content.ConsoleDBSQL != "" {
		logger.Info("database", "开始恢复 Console 数据库", nil)
		logrus.Infof("[%s] Restoring Console DB from: %s", restoreID, content.ConsoleDBSQL)

		// 从 DSN 提取数据库连接信息
		consoleDBConfig, err := db.ExtractDBConfig(s.dbManager.GetConsoleDSN())
		if err != nil {
			logger.Error("database", fmt.Sprintf("Console DB 连接信息提取失败: %v", err), nil)
			return fmt.Errorf("failed to extract console DB config: %w", err)
		}

		// Step 2.1: 备份 region_info 表（保留当前环境配置）
		logger.Info("database", "备份当前集群配置信息 (region_info)", nil)
		oldRegionInfo, err := s.backupRegionInfo(consoleDBConfig)
		if err != nil {
			logrus.Warnf("[%s] Failed to backup region_info: %v", restoreID, err)
			logger.Warning("database", fmt.Sprintf("⚠ 备份 region_info 失败: %v", err), nil)
		}

		// Step 2.2: 执行 SQL 导入
		opts := &DBRestoreOptions{
			Host:         consoleDBConfig.Host,
			Port:         consoleDBConfig.Port,
			User:         consoleDBConfig.User,
			Password:     consoleDBConfig.Password,
			Database:     consoleDBConfig.Database,
			SQLFilePath:  content.ConsoleDBSQL,
			DropDatabase: true, // 全量覆盖模式
		}

		if err := restorer.RestoreDatabase(opts); err != nil {
			logger.Error("database", fmt.Sprintf("Console DB 恢复失败: %v", err), nil)
			// Console DB 恢复失败不影响整体流程，记录警告即可
			logrus.Warnf("[%s] Console DB restore failed (non-critical): %v", restoreID, err)
			progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("⚠ Console DB 恢复失败: %v", err))
			logger.Warning("database", fmt.Sprintf("⚠ Console DB 恢复失败: %v", err), nil)
		} else {
			logger.Info("database", "✓ Console 数据库恢复完成", nil)
			logrus.Infof("[%s] Console DB restored successfully", restoreID)

			// Step 2.3: 恢复 region_info 环境配置字段
			if oldRegionInfo != nil {
				logger.Info("database", "恢复集群环境配置 (region_info)", nil)
				if err := s.restoreRegionInfoConfig(consoleDBConfig, oldRegionInfo); err != nil {
					logrus.Warnf("[%s] Failed to restore region_info config: %v", restoreID, err)
					logger.Warning("database", fmt.Sprintf("⚠ 恢复 region_info 配置失败: %v", err), nil)
				} else {
					logger.Info("database", "✓ 集群环境配置已恢复", nil)
				}
			}
		}
	}

	// 3. 收集恢复统计数据
	logger.Info("stats", "收集恢复统计数据", nil)
	if err := s.collectRestoreStatistics(restoreID, progress, logger); err != nil {
		logrus.Warnf("[%s] Failed to collect restore statistics: %v", restoreID, err)
		logger.Warning("stats", fmt.Sprintf("⚠ 统计数据收集失败: %v", err), nil)
	}

	return nil
}

// collectRestoreStatistics 收集恢复后的统计数据
func (s *RestoreService) collectRestoreStatistics(restoreID string, progress *RestoreProgress, logger event.EventLogger) error {
	regionDB := s.dbManager.GetRegionDB()

	if regionDB == nil {
		return fmt.Errorf("region database not connected")
	}

	// 统计 Region DB 数据
	var tenantCount int64
	if err := regionDB.Table("tenants").Count(&tenantCount).Error; err == nil {
		progress.TenantsRestored = int(tenantCount)
	}

	var appCount int64
	if err := regionDB.Table("tenant_service_group").Count(&appCount).Error; err == nil {
		progress.AppsRestored = int(appCount)
	}

	var componentCount int64
	if err := regionDB.Table("tenant_services").Count(&componentCount).Error; err == nil {
		progress.ComponentsRestored = int(componentCount)
	}

	// 记录统计信息
	logger.Info("stats", "恢复统计:", nil)
	logger.Info("stats", fmt.Sprintf("  ✓ 租户数: %d", progress.TenantsRestored), nil)
	logger.Info("stats", fmt.Sprintf("  ✓ 应用数: %d", progress.AppsRestored), nil)
	logger.Info("stats", fmt.Sprintf("  ✓ 组件数: %d", progress.ComponentsRestored), nil)

	logrus.Infof("[%s] Restore statistics: %d tenants, %d apps, %d components",
		restoreID, progress.TenantsRestored, progress.AppsRestored, progress.ComponentsRestored)

	return nil
}


// restoreK8sResourcesV2 恢复K8s资源
func (s *RestoreService) restoreK8sResourcesV2(restoreID string, content *BackupContent, req *CreateRestoreRequest, progress *RestoreProgress, logger event.EventLogger) error {
	logrus.Infof("[%s] Restoring K8s resources (V2)...", restoreID)
	logger.Info("k8s_v2", "使用 V2 恢复器（全量覆盖模式）", nil)

	// 解析所有命名空间的 YAML 文件
	k8sResourcesV2 := &K8sResourcesV2{
		Version:            "2.0",
		NamespaceResources: make(map[string]*NamespaceResources),
		PVs:                []*corev1.PersistentVolume{},
	}

	logger.Info("k8s_v2", "开始解析命名空间资源", nil)
	// 解析每个命名空间的 YAML
	for namespace, yamlContent := range content.K8sResourcesV2 {
		if namespace == "_global" {
			// 解析全局 PVs
			pvList, err := parseGlobalPVs(yamlContent)
			if err != nil {
				logrus.Warnf("Failed to parse global PVs: %v", err)
				logger.Warning("k8s_v2", fmt.Sprintf("⚠ 解析全局 PV 失败: %v", err), nil)
				continue
			}
			k8sResourcesV2.PVs = pvList
			logrus.Infof("[%s] Parsed %d global PVs", restoreID, len(pvList))
			logger.Info("k8s_v2", fmt.Sprintf("✓ 解析全局 PV: %d 个", len(pvList)), nil)
		} else {
			// 解析命名空间资源
			nsRes, err := parseNamespaceYAML(namespace, yamlContent)
			if err != nil {
				logrus.Warnf("Failed to parse namespace %s: %v", namespace, err)
				progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("⚠ 解析命名空间 %s 失败: %v", namespace, err))
				logger.Warning("k8s_v2", fmt.Sprintf("⚠ 解析命名空间 %s 失败: %v", namespace, err), nil)
				continue
			}
			k8sResourcesV2.NamespaceResources[namespace] = nsRes
			logrus.Infof("[%s] Parsed namespace %s: %d resources", restoreID, namespace,
				len(nsRes.Deployments)+len(nsRes.StatefulSets)+len(nsRes.Services)+len(nsRes.PVCs))
			logger.Info("k8s_v2", fmt.Sprintf("✓ 解析命名空间 %s: %d 个资源", namespace,
				len(nsRes.Deployments)+len(nsRes.StatefulSets)+len(nsRes.Services)+len(nsRes.PVCs)), nil)
		}
	}

	k8sResourcesV2.TotalNamespaces = len(k8sResourcesV2.NamespaceResources)
	logger.Info("k8s_v2", fmt.Sprintf("✓ 解析完成，共 %d 个命名空间", k8sResourcesV2.TotalNamespaces), nil)

	// 创建 K8s 恢复器 V2
	logger.Info("k8s_v2", "创建 Kubernetes V2 恢复器", nil)
	restorer, err := NewK8sRestorerV2("", nil)
	if err != nil {
		logger.Error("k8s_v2", fmt.Sprintf("创建恢复器失败: %v", err), nil)
		return fmt.Errorf("failed to create K8s restorer V2: %w", err)
	}

	// 获取当前 Pod 所在的命名空间（避免恢复时删除自己）
	currentNamespace := getCurrentNamespace()
	excludeNamespaces := []string{}
	if currentNamespace != "" {
		excludeNamespaces = append(excludeNamespaces, currentNamespace)
		logrus.Warnf("Detected current namespace: %s - will exclude from restore to prevent self-deletion", currentNamespace)
		logger.Info("k8s_v2", fmt.Sprintf("⚠️  排除当前命名空间 %s（避免自我删除）", currentNamespace), nil)
	}

	// 配置恢复选项
	opts := &K8sRestoreOptionsV2{
		FullOverwrite:     true,  // 全量覆盖模式
		DryRun:            false,
		DeleteTimeout:     5 * time.Minute,
		ExcludeNamespaces: excludeNamespaces, // 排除当前命名空间
	}

	// 执行恢复
	progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("开始 V2 恢复: %d 个命名空间", k8sResourcesV2.TotalNamespaces))
	logger.Info("k8s_v2", fmt.Sprintf("开始恢复 %d 个命名空间到集群", k8sResourcesV2.TotalNamespaces), nil)
	result, err := restorer.RestoreResources(k8sResourcesV2, opts)
	if err != nil {
		logger.Error("k8s_v2", fmt.Sprintf("恢复失败: %v", err), nil)
		return fmt.Errorf("K8s V2 restore failed: %w", err)
	}

	// 更新进度统计
	stats := result.GetRestoreStats()
	progress.PVsRestored = stats.TotalCreated  // V2 使用总创建数
	progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("✓ 已处理 %d 个命名空间", stats.NamespaceProcessed))
	progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("✓ 已跳过 %d 个命名空间", stats.NamespaceSkipped))
	progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("✓ 已删除 %d 个资源", stats.TotalDeleted))
	progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("✓ 已创建 %d 个资源", stats.TotalCreated))

	logger.Info("k8s_v2", "资源恢复统计:", nil)
	logger.Info("k8s_v2", fmt.Sprintf("  ✓ 处理命名空间: %d", stats.NamespaceProcessed), nil)
	logger.Info("k8s_v2", fmt.Sprintf("  ✓ 跳过命名空间: %d", stats.NamespaceSkipped), nil)
	logger.Info("k8s_v2", fmt.Sprintf("  ✓ 删除资源: %d", stats.TotalDeleted), nil)
	logger.Info("k8s_v2", fmt.Sprintf("  ✓ 创建资源: %d", stats.TotalCreated), nil)
	logger.Info("k8s_v2", fmt.Sprintf("  ✓ 耗时: %v", stats.Duration), nil)

	// 记录警告
	for _, warning := range result.Warnings {
		logrus.Warnf("[%s] K8s V2 restore warning: %s", restoreID, warning)
		progress.StepDetails = append(progress.StepDetails, "⚠ 警告: "+warning)
		logger.Warning("k8s_v2", "⚠ "+warning, nil)
	}

	// 记录错误
	for _, errMsg := range result.Errors {
		logrus.Errorf("[%s] K8s V2 restore error: %s", restoreID, errMsg)
		progress.StepDetails = append(progress.StepDetails, "✗ 错误: "+errMsg)
		logger.Error("k8s_v2", "✗ "+errMsg, nil)
	}

	logrus.Infof("[%s] K8s resources (V2) restored: %d namespaces processed, %d resources created in %v",
		restoreID, stats.NamespaceProcessed, stats.TotalCreated, stats.Duration)

	return nil
}

// rollbackRestore 回滚恢复（失败时清理）
func (s *RestoreService) rollbackRestore(restoreID string, progress *RestoreProgress, logger event.EventLogger) {
	logrus.Warnf("[%s] Starting rollback...", restoreID)
	progress.CurrentStep = "回滚中"
	progress.StepDetails = append(progress.StepDetails, "⚠ 因失败开始回滚")
	logger.Warning("rollback", "⚠ 恢复失败，开始回滚操作", nil)

	// 1. 清理临时工作目录
	workDir := filepath.Join(s.workDir, "restores", restoreID)
	if _, err := os.Stat(workDir); err == nil {
		if err := os.RemoveAll(workDir); err != nil {
			logrus.Errorf("[%s] Failed to remove work directory: %v", restoreID, err)
			progress.StepDetails = append(progress.StepDetails, fmt.Sprintf("✗ 清理工作目录失败: %v", err))
		} else {
			logrus.Infof("[%s] Cleaned up work directory: %s", restoreID, workDir)
			progress.StepDetails = append(progress.StepDetails, "✓ 已清理临时文件")
		}
	}

	// 2. 记录恢复状态信息
	rollbackSummary := []string{}

	if progress.MetadataRestored {
		rollbackSummary = append(rollbackSummary, fmt.Sprintf(
			"- 平台元数据已部分恢复 (%d 个租户, %d 个应用, %d 个组件)",
			progress.TenantsRestored, progress.AppsRestored, progress.ComponentsRestored))
		rollbackSummary = append(rollbackSummary,
			"  注意: 元数据记录仍在数据库中，如需删除请手动处理")
	}

	if progress.K8sRestored {
		rollbackSummary = append(rollbackSummary, fmt.Sprintf(
			"- K8s 资源已部分恢复 (%d 个 PV, %d 个 PVC)",
			progress.PVsRestored, progress.PVCsRestored))
		rollbackSummary = append(rollbackSummary,
			"  注意: K8s 资源仍在集群中，使用 kubectl 检查并删除")
	}

	// 3. 记录回滚信息
	if len(rollbackSummary) > 0 {
		logrus.Warnf("[%s] Rollback summary:\n%s", restoreID, strings.Join(rollbackSummary, "\n"))
		progress.StepDetails = append(progress.StepDetails, "⚠ 回滚完成 - 可能需要手动清理:")
		for _, item := range rollbackSummary {
			progress.StepDetails = append(progress.StepDetails, "  "+item)
		}
	} else {
		logrus.Infof("[%s] No resources were restored, rollback completed", restoreID)
		progress.StepDetails = append(progress.StepDetails, "✓ 回滚完成 - 未恢复任何资源")
	}

	// 4. 记录手动清理建议
	cleanupGuide := []string{
		"手动清理指南:",
		"1. 检查数据库中的部分元数据: SELECT * FROM tenants WHERE region_name = '<target_region>'",
		"2. 检查 K8s 资源: kubectl get pv,pvc -n <namespace>",
		"3. 必要时删除: DELETE FROM tenants WHERE ...; kubectl delete pv <pv-name>",
	}
	logrus.Warnf("[%s] %s", restoreID, strings.Join(cleanupGuide, "\n   "))

	logrus.Warnf("[%s] Rollback completed - review logs for cleanup details", restoreID)
}

// updateRestoreTaskStatus 更新恢复任务状态到数据库
func (s *RestoreService) updateRestoreTaskStatus(restoreID, status, errorMessage string) {
	updates := map[string]interface{}{
		"status": status,
	}

	if status == "completed" || status == "failed" || status == "cancelled" {
		endTime := time.Now()
		updates["end_time"] = &endTime
	}

	if errorMessage != "" {
		updates["error_message"] = errorMessage
	}

	if err := s.dbManager.GetPluginDB().Model(&models.RestoreTask{}).
		Where("restore_id = ?", restoreID).
		Updates(updates).Error; err != nil {
		logrus.Errorf("[%s] Failed to update restore task status: %v", restoreID, err)
	}
}

// GetRestoreProgress 获取恢复进度
func (s *RestoreService) GetRestoreProgress(restoreID string) (*RestoreProgress, error) {
	s.mu.RLock()
	progress, exists := s.activeRestores[restoreID]
	s.mu.RUnlock()

	if !exists {
		// 如果内存中不存在，尝试从数据库获取
		var task models.RestoreTask
		if err := s.dbManager.GetPluginDB().Where("restore_id = ?", restoreID).First(&task).Error; err != nil {
			if err == gorm.ErrRecordNotFound {
				return nil, fmt.Errorf("restore task not found: %s", restoreID)
			}
			return nil, fmt.Errorf("failed to query restore task: %w", err)
		}

		// 从数据库构建进度对象
		return &RestoreProgress{
			RestoreID:    task.RestoreID,
			BackupID:     task.BackupID,
			Status:       task.Status,
			StartTime:    task.StartTime,
			EndTime:      task.EndTime,
			ErrorMessage: task.ErrorMessage,
		}, nil
	}

	return progress, nil
}

// ListRestoreTasks 列出所有恢复任务
func (s *RestoreService) ListRestoreTasks() ([]*models.RestoreTask, error) {
	var tasks []*models.RestoreTask
	if err := s.dbManager.GetPluginDB().Order("created_at DESC").Find(&tasks).Error; err != nil {
		return nil, fmt.Errorf("failed to list restore tasks: %w", err)
	}
	return tasks, nil
}

// createS3ClientForBackup 根据备份的StorageID动态创建S3客户端
func (s *RestoreService) createS3ClientForBackup(backup *models.Backup) (*storage.S3Client, error) {
	if backup.StorageID == "" {
		return nil, fmt.Errorf("backup has no storage_id")
	}

	// 从数据库获取S3存储配置
	var s3Storage models.S3Storage
	if err := s.dbManager.GetPluginDB().Where("storage_id = ?", backup.StorageID).First(&s3Storage).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, fmt.Errorf("storage not found: %s", backup.StorageID)
		}
		return nil, fmt.Errorf("failed to get storage config: %w", err)
	}

	// 解密 SecretKey
	secretKey, err := s.decryptSecretKey(s3Storage.SecretKey)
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
func (s *RestoreService) decryptSecretKey(encryptedKey string) (string, error) {
	// 如果没有配置加密密钥，返回原始值
	if len(s.encryptionKey) == 0 {
		return encryptedKey, nil
	}

	// Base64 解码
	ciphertext, err := base64.StdEncoding.DecodeString(encryptedKey)
	if err != nil {
		// 解码失败，可能是未加密的密钥，直接返回
		return encryptedKey, nil
	}

	// 创建 AES cipher
	block, err := aes.NewCipher(s.encryptionKey)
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

// parseGlobalPVs 解析全局 PV YAML
func parseGlobalPVs(yamlContent []byte) ([]*corev1.PersistentVolume, error) {
	pvs := []*corev1.PersistentVolume{}

	// 分割 YAML 文档（由 --- 分隔）
	docs := bytes.Split(yamlContent, []byte("\n---\n"))

	for i, doc := range docs {
		doc = bytes.TrimSpace(doc)
		if len(doc) == 0 {
			continue
		}

		// 解析为通用对象以获取 Kind
		var meta metav1.TypeMeta
		if err := yaml.Unmarshal(doc, &meta); err != nil {
			logrus.Warnf("Failed to parse document %d metadata: %v", i, err)
			continue
		}

		if meta.Kind == "PersistentVolume" {
			var pv corev1.PersistentVolume
			if err := yaml.Unmarshal(doc, &pv); err != nil {
				logrus.Warnf("Failed to parse PersistentVolume %d: %v", i, err)
				continue
			}
			pvs = append(pvs, &pv)
		}
	}

	return pvs, nil
}

// parseNamespaceYAML 解析命名空间 YAML
func parseNamespaceYAML(namespace string, yamlContent []byte) (*NamespaceResources, error) {
	nsRes := &NamespaceResources{
		Namespace: namespace,
	}

	// 分割 YAML 文档（由 --- 分隔）
	docs := bytes.Split(yamlContent, []byte("\n---\n"))

	for i, doc := range docs {
		doc = bytes.TrimSpace(doc)
		if len(doc) == 0 {
			continue
		}

		// 解析为通用对象以获取 Kind
		var meta metav1.TypeMeta
		if err := yaml.Unmarshal(doc, &meta); err != nil {
			logrus.Warnf("Failed to parse document %d metadata: %v", i, err)
			continue
		}

		// 根据 Kind 解析为对应的类型
		switch meta.Kind {
		case "Deployment":
			var deploy appsv1.Deployment
			if err := yaml.Unmarshal(doc, &deploy); err != nil {
				logrus.Warnf("Failed to parse Deployment %d: %v", i, err)
				continue
			}
			nsRes.Deployments = append(nsRes.Deployments, &deploy)

		case "StatefulSet":
			var sts appsv1.StatefulSet
			if err := yaml.Unmarshal(doc, &sts); err != nil {
				logrus.Warnf("Failed to parse StatefulSet %d: %v", i, err)
				continue
			}
			nsRes.StatefulSets = append(nsRes.StatefulSets, &sts)

		case "DaemonSet":
			var ds appsv1.DaemonSet
			if err := yaml.Unmarshal(doc, &ds); err != nil {
				logrus.Warnf("Failed to parse DaemonSet %d: %v", i, err)
				continue
			}
			nsRes.DaemonSets = append(nsRes.DaemonSets, &ds)

		case "Job":
			var job batchv1.Job
			if err := yaml.Unmarshal(doc, &job); err != nil {
				logrus.Warnf("Failed to parse Job %d: %v", i, err)
				continue
			}
			nsRes.Jobs = append(nsRes.Jobs, &job)

		case "CronJob":
			var cj batchv1.CronJob
			if err := yaml.Unmarshal(doc, &cj); err != nil {
				logrus.Warnf("Failed to parse CronJob %d: %v", i, err)
				continue
			}
			nsRes.CronJobs = append(nsRes.CronJobs, &cj)

		case "Service":
			var svc corev1.Service
			if err := yaml.Unmarshal(doc, &svc); err != nil {
				logrus.Warnf("Failed to parse Service %d: %v", i, err)
				continue
			}
			nsRes.Services = append(nsRes.Services, &svc)

		case "ConfigMap":
			var cm corev1.ConfigMap
			if err := yaml.Unmarshal(doc, &cm); err != nil {
				logrus.Warnf("Failed to parse ConfigMap %d: %v", i, err)
				continue
			}
			nsRes.ConfigMaps = append(nsRes.ConfigMaps, &cm)

		case "Secret":
			var secret corev1.Secret
			if err := yaml.Unmarshal(doc, &secret); err != nil {
				logrus.Warnf("Failed to parse Secret %d: %v", i, err)
				continue
			}
			nsRes.Secrets = append(nsRes.Secrets, &secret)

		case "PersistentVolumeClaim":
			var pvc corev1.PersistentVolumeClaim
			if err := yaml.Unmarshal(doc, &pvc); err != nil {
				logrus.Warnf("Failed to parse PersistentVolumeClaim %d: %v", i, err)
				continue
			}
			nsRes.PVCs = append(nsRes.PVCs, &pvc)

		case "ApisixRoute":
			var obj unstructured.Unstructured
			if err := yaml.Unmarshal(doc, &obj); err != nil {
				logrus.Warnf("Failed to parse ApisixRoute %d: %v", i, err)
				continue
			}
			nsRes.ApisixRoutes = append(nsRes.ApisixRoutes, &obj)

		case "ApisixUpstream":
			var obj unstructured.Unstructured
			if err := yaml.Unmarshal(doc, &obj); err != nil {
				logrus.Warnf("Failed to parse ApisixUpstream %d: %v", i, err)
				continue
			}
			nsRes.ApisixUpstreams = append(nsRes.ApisixUpstreams, &obj)

		case "ApisixTls":
			var obj unstructured.Unstructured
			if err := yaml.Unmarshal(doc, &obj); err != nil {
				logrus.Warnf("Failed to parse ApisixTls %d: %v", i, err)
				continue
			}
			nsRes.ApisixTls = append(nsRes.ApisixTls, &obj)

		default:
			logrus.Debugf("Skipping unsupported resource kind: %s", meta.Kind)
		}
	}

	return nsRes, nil
}

// applyK8sResourceTable 应用 k8s_resources 表中的平台特殊资源
// 这个函数在数据库和 K8s 资源恢复之后执行
// 从 k8s_resources 表读取 state=1 的资源并 apply 到集群
func (s *RestoreService) applyK8sResourceTable(restoreID string, req *CreateRestoreRequest, progress *RestoreProgress, logger event.EventLogger) error {
	logrus.Infof("[%s] Applying k8s_resources table entries...", restoreID)
	logger.Info("k8s_table", "正在查询 k8s_resources 表", nil)

	regionDB := s.dbManager.GetRegionDB()
	if regionDB == nil {
		return fmt.Errorf("region database not connected")
	}

	// 从 Region DB 查询 state=1 的资源 (1表示需要创建的资源)
	var k8sResources []struct {
		AppID        string `gorm:"column:app_id"`
		Name         string `gorm:"column:name"`
		Kind         string `gorm:"column:kind"`
		Content      string `gorm:"column:content"`
		ErrorOverview string `gorm:"column:error_overview"`
		State        int    `gorm:"column:state"`
	}

	if err := regionDB.Table("k8s_resources").
		Where("state = ?", 1).
		Find(&k8sResources).Error; err != nil {
		return fmt.Errorf("failed to query k8s_resources table: %w", err)
	}

	if len(k8sResources) == 0 {
		logrus.Infof("[%s] No k8s_resources entries to apply (state=1)", restoreID)
		logger.Info("k8s_table", "没有需要应用的平台资源", nil)
		return nil
	}

	logrus.Infof("[%s] Found %d k8s_resources entries to apply (state=1)", restoreID, len(k8sResources))
	logger.Info("k8s_table", fmt.Sprintf("找到 %d 个平台资源需要应用", len(k8sResources)), nil)

	// 创建 K8s 客户端
	restorer, err := NewK8sRestorerV2("", nil)
	if err != nil {
		return fmt.Errorf("failed to create K8s restorer: %w", err)
	}

	// 统计
	applied := 0
	skipped := 0
	failed := 0

	// 遍历每条记录
	for _, res := range k8sResources {
		if res.Content == "" || res.Kind == "" {
			logrus.Debugf("[%s] Skipping k8s_resource: empty content or kind (app_id=%s, name=%s)",
				restoreID, res.AppID, res.Name)
			skipped++
			continue
		}

		// 解析 YAML 内容
		var obj unstructured.Unstructured
		if err := yaml.Unmarshal([]byte(res.Content), &obj); err != nil {
			logrus.Warnf("[%s] Failed to parse k8s_resource YAML (app_id=%s, name=%s, kind=%s): %v",
				restoreID, res.AppID, res.Name, res.Kind, err)
			failed++
			continue
		}

		namespace := obj.GetNamespace()
		if namespace == "" {
			logrus.Debugf("[%s] Skipping k8s_resource without namespace (app_id=%s, name=%s, kind=%s)",
				restoreID, res.AppID, res.Name, res.Kind)
			skipped++
			continue
		}

		// 应用资源
		if err := s.applyK8sResourceObject(&obj, restorer); err != nil {
			logrus.Warnf("[%s] Failed to apply k8s_resource %s/%s (kind=%s): %v",
				restoreID, namespace, res.Name, res.Kind, err)
			failed++
			continue
		}

		applied++
		logrus.Infof("[%s] Applied k8s_resource: %s/%s (kind=%s, app_id=%s)",
			restoreID, namespace, res.Name, res.Kind, res.AppID)
	}

	logrus.Infof("[%s] k8s_resources table apply completed: %d applied, %d skipped, %d failed",
		restoreID, applied, skipped, failed)

	// 记录详细统计
	logger.Info("k8s_table", fmt.Sprintf("平台资源应用完成: 成功=%d, 跳过=%d, 失败=%d",
		applied, skipped, failed), nil)

	if applied > 0 {
		progress.StepDetails = append(progress.StepDetails,
			fmt.Sprintf("✓ 平台资源: 成功=%d, 跳过=%d, 失败=%d", applied, skipped, failed))
	}

	if failed > 0 {
		progress.StepDetails = append(progress.StepDetails,
			fmt.Sprintf("⚠ 有 %d 个平台资源应用失败，请检查日志", failed))
	}

	return nil
}

// applyK8sResourceObject 应用单个 K8s 资源对象
func (s *RestoreService) applyK8sResourceObject(obj *unstructured.Unstructured, restorer *K8sRestorerV2) error {
	kind := obj.GetKind()
	namespace := obj.GetNamespace()
	name := obj.GetName()

	// 创建一个简单的结果对象用于跟踪
	result := &K8sRestoreResultV2{
		ResourcesCreated: make(map[string]int),
		ResourcesDeleted: make(map[string]int),
	}

	opts := &K8sRestoreOptionsV2{
		FullOverwrite: false, // 不删除现有资源
		DryRun:        false,
	}

	// 根据资源类型应用
	switch kind {
	case "Deployment":
		var deploy appsv1.Deployment
		if err := convertUnstructured(obj, &deploy); err != nil {
			return err
		}
		return restorer.restoreDeployment(&deploy, opts, result)

	case "StatefulSet":
		var sts appsv1.StatefulSet
		if err := convertUnstructured(obj, &sts); err != nil {
			return err
		}
		return restorer.restoreStatefulSet(&sts, opts, result)

	case "DaemonSet":
		var ds appsv1.DaemonSet
		if err := convertUnstructured(obj, &ds); err != nil {
			return err
		}
		return restorer.restoreDaemonSet(&ds, opts, result)

	case "Job":
		var job batchv1.Job
		if err := convertUnstructured(obj, &job); err != nil {
			return err
		}
		return restorer.restoreJob(&job, opts, result)

	case "CronJob":
		var cj batchv1.CronJob
		if err := convertUnstructured(obj, &cj); err != nil {
			return err
		}
		return restorer.restoreCronJob(&cj, opts, result)

	case "Service":
		var svc corev1.Service
		if err := convertUnstructured(obj, &svc); err != nil {
			return err
		}
		return restorer.restoreService(&svc, opts, result)

	case "ConfigMap":
		var cm corev1.ConfigMap
		if err := convertUnstructured(obj, &cm); err != nil {
			return err
		}
		return restorer.restoreConfigMap(&cm, opts, result)

	case "Secret":
		var secret corev1.Secret
		if err := convertUnstructured(obj, &secret); err != nil {
			return err
		}
		return restorer.restoreSecret(&secret, opts, result)

	case "PersistentVolumeClaim":
		var pvc corev1.PersistentVolumeClaim
		if err := convertUnstructured(obj, &pvc); err != nil {
			return err
		}
		return restorer.restorePVC(&pvc, opts, result)

	case "ApisixRoute", "ApisixUpstream", "ApisixTls":
		// APISIX CRDs 直接使用 unstructured
		return restorer.restoreApisixCRD(obj, kind, opts, result)

	default:
		logrus.Debugf("Unsupported k8s_resource kind: %s for %s/%s, skipping", kind, namespace, name)
		return nil
	}
}

// convertUnstructured 将 unstructured 对象转换为具体类型
func convertUnstructured(obj *unstructured.Unstructured, target interface{}) error {
	content, err := obj.MarshalJSON()
	if err != nil {
		return fmt.Errorf("failed to marshal unstructured: %w", err)
	}
	if err := json.Unmarshal(content, target); err != nil {
		return fmt.Errorf("failed to unmarshal to target type: %w", err)
	}
	return nil
}

// RegionInfo region_info 表结构
type RegionInfo struct {
	ID                int       `gorm:"column:ID;primaryKey"`
	RegionID          string    `gorm:"column:region_id"`
	RegionName        string    `gorm:"column:region_name"`
	RegionAlias       string    `gorm:"column:region_alias"`
	RegionType        string    `gorm:"column:region_type"`
	URL               string    `gorm:"column:url"`
	Wsurl             string    `gorm:"column:wsurl"`
	Httpdomain        string    `gorm:"column:httpdomain"`
	Tcpdomain         string    `gorm:"column:tcpdomain"`
	Token             string    `gorm:"column:token"`
	Status            string    `gorm:"column:status"`
	CreateTime        time.Time `gorm:"column:create_time"`
	Desc              string    `gorm:"column:desc"`
	Scope             string    `gorm:"column:scope"`
	SslCaCert         string    `gorm:"column:ssl_ca_cert"`
	CertFile          string    `gorm:"column:cert_file"`
	KeyFile           string    `gorm:"column:key_file"`
	EnterpriseID      string    `gorm:"column:enterprise_id"`
	Provider          string    `gorm:"column:provider"`
	ProviderClusterID string    `gorm:"column:provider_cluster_id"`
}

func (RegionInfo) TableName() string {
	return "region_info"
}

// backupRegionInfo 备份当前的 region_info 数据
func (s *RestoreService) backupRegionInfo(dbConfig *db.DBConnectionConfig) (*RegionInfo, error) {
	// 连接到 Console 数据库
	dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=True&loc=Local",
		dbConfig.User, dbConfig.Password, dbConfig.Host, dbConfig.Port, dbConfig.Database)

	consoleDB, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	if err != nil {
		return nil, fmt.Errorf("failed to connect to console database: %w", err)
	}

	// 查询 region_info 表（只有一条记录）
	var regionInfo RegionInfo
	if err := consoleDB.First(&regionInfo).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			logrus.Warn("region_info table is empty, no backup needed")
			return nil, nil
		}
		return nil, fmt.Errorf("failed to query region_info: %w", err)
	}

	logrus.Infof("Backed up region_info: region_id=%s, url=%s, httpdomain=%s",
		regionInfo.RegionID, regionInfo.URL, regionInfo.Httpdomain)

	return &regionInfo, nil
}

// restoreRegionInfoConfig 恢复 region_info 的环境配置字段
// 保留旧数据的字段：url、wsurl、httpdomain、tcpdomain、token、status、ssl_ca_cert、cert_file、key_file、provider、provider_cluster_id
// 使用新数据的字段：region_id、region_name、enterprise_id
func (s *RestoreService) restoreRegionInfoConfig(dbConfig *db.DBConnectionConfig, oldRegionInfo *RegionInfo) error {
	// 连接到 Console 数据库
	dsn := fmt.Sprintf("%s:%s@tcp(%s:%d)/%s?charset=utf8mb4&parseTime=True&loc=Local",
		dbConfig.User, dbConfig.Password, dbConfig.Host, dbConfig.Port, dbConfig.Database)

	consoleDB, err := gorm.Open(mysql.Open(dsn), &gorm.Config{})
	if err != nil {
		return fmt.Errorf("failed to connect to console database: %w", err)
	}

	// 更新 region_info 表，恢复环境配置字段
	// 注意：只更新环境相关字段，不更新业务字段（region_id、region_name、enterprise_id）
	updates := map[string]interface{}{
		"region_alias":         oldRegionInfo.RegionAlias,
		"region_type":          oldRegionInfo.RegionType,
		"url":                  oldRegionInfo.URL,
		"wsurl":                oldRegionInfo.Wsurl,
		"httpdomain":           oldRegionInfo.Httpdomain,
		"tcpdomain":            oldRegionInfo.Tcpdomain,
		"token":                oldRegionInfo.Token,
		"status":               oldRegionInfo.Status,
		"desc":                 oldRegionInfo.Desc,
		"scope":                oldRegionInfo.Scope,
		"ssl_ca_cert":          oldRegionInfo.SslCaCert,
		"cert_file":            oldRegionInfo.CertFile,
		"key_file":             oldRegionInfo.KeyFile,
		"provider":             oldRegionInfo.Provider,
		"provider_cluster_id":  oldRegionInfo.ProviderClusterID,
	}

	// 执行更新（更新第一条记录，因为 region_info 只有一条）
	if err := consoleDB.Model(&RegionInfo{}).Where("1=1").Updates(updates).Error; err != nil {
		return fmt.Errorf("failed to update region_info: %w", err)
	}

	// 安全截取 token 用于日志显示
	tokenPreview := oldRegionInfo.Token
	if len(tokenPreview) > 10 {
		tokenPreview = tokenPreview[:10] + "..."
	} else if tokenPreview == "" {
		tokenPreview = "(empty)"
	}

	logrus.Infof("Restored region_info config: url=%s, httpdomain=%s, token=%s",
		oldRegionInfo.URL, oldRegionInfo.Httpdomain, tokenPreview)

	return nil
}

// getCurrentNamespace 获取当前 Pod 所在的命名空间
// 在 Kubernetes 中运行时，ServiceAccount 会将命名空间信息挂载到文件中
func getCurrentNamespace() string {
	// 1. 优先从环境变量获取
	if ns := os.Getenv("POD_NAMESPACE"); ns != "" {
		return ns
	}

	// 2. 从 ServiceAccount 挂载的文件读取
	nsFile := "/var/run/secrets/kubernetes.io/serviceaccount/namespace"
	data, err := os.ReadFile(nsFile)
	if err != nil {
		logrus.Debugf("Failed to read namespace from %s: %v", nsFile, err)
		return ""
	}

	namespace := strings.TrimSpace(string(data))
	return namespace
}
