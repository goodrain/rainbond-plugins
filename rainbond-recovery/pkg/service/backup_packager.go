package service

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/sirupsen/logrus"
)

// BackupPackager 备份打包器
type BackupPackager struct {
	workDir   string // 工作目录（临时目录）
	s3Client  *storage.S3Client
	storageID string
}

// NewBackupPackager 创建备份打包器
func NewBackupPackager(workDir string, s3Client *storage.S3Client, storageID string) *BackupPackager {
	return &BackupPackager{
		workDir:   workDir,
		s3Client:  s3Client,
		storageID: storageID,
	}
}

// BackupManifest 备份清单
type BackupManifest struct {
	Version      string    `json:"version"`
	BackupID     string    `json:"backup_id"`
	BackupName   string    `json:"backup_name"`
	BackupType   string    `json:"backup_type"` // manual, scheduled
	BackupTime   time.Time `json:"backup_time"`
	TenantCount  int64     `json:"tenant_count"`
	UserCount    int       `json:"user_count"`
	AppCount     int64     `json:"app_count"`
	ServiceCount int64     `json:"service_count"`
	PVCCount     int       `json:"pvc_count"`
	PVCount      int       `json:"pv_count"`
	BackupSize   int64     `json:"backup_size"`
	Checksum     string    `json:"checksum"`

	// V2 新增字段
	K8sVersion       string `json:"k8s_version,omitempty"`       // K8s 备份版本（v1/v2）
	NamespaceCount   int    `json:"namespace_count,omitempty"`   // 备份的命名空间数量
	DeploymentCount  int    `json:"deployment_count,omitempty"`  // Deployment 数量
	StatefulSetCount int    `json:"statefulset_count,omitempty"` // StatefulSet 数量
	DaemonSetCount   int    `json:"daemonset_count,omitempty"`   // DaemonSet 数量
	JobCount         int    `json:"job_count,omitempty"`         // Job 数量
	CronJobCount     int    `json:"cronjob_count,omitempty"`     // CronJob 数量
	K8sServiceCount  int    `json:"k8s_service_count,omitempty"` // Service 数量（K8s）
	ConfigMapCount   int    `json:"configmap_count,omitempty"`   // ConfigMap 数量
	SecretCount      int    `json:"secret_count,omitempty"`      // Secret 数量
}

// BackupPackageOptions 备份打包选项
type BackupPackageOptions struct {
	BackupID       string
	BackupName     string
	BackupType     string
	RegionSQLPath  string            // Region 数据库 SQL 文件路径
	ConsoleSQLPath string            // Console 数据库 SQL 文件路径
	K8sResourcesV2 map[string][]byte // K8s资源YAML（V2 - 按命名空间）
	BackupStats    *BackupStatistics // 备份统计数据
	K8sStatsV2     *K8sExportStatsV2 // K8s资源统计（V2）
}

// PackageBackup 打包备份
// 1. 创建备份目录结构
// 2. 生成manifest.json
// 3. 打包为tar.gz
// 4. 计算checksum
// 5. 上传到S3
// 6. 更新S3索引
func (p *BackupPackager) PackageBackup(opts *BackupPackageOptions) (string, error) {
	logrus.Info("Starting backup packaging...")

	// 1. 创建备份目录结构
	backupDir := filepath.Join(p.workDir, opts.BackupID)
	if err := p.createBackupDirectory(backupDir); err != nil {
		return "", fmt.Errorf("failed to create backup directory: %w", err)
	}
	defer os.RemoveAll(backupDir) // 清理临时目录

	logrus.Infof("Created backup directory: %s", backupDir)

	// 2. 写入元数据文件
	if err := p.writeMetadataFiles(backupDir, opts); err != nil {
		return "", fmt.Errorf("failed to write metadata files: %w", err)
	}

	// 3. 生成manifest.json
	manifest := &BackupManifest{
		Version:    "2.0", // 新版本号
		BackupID:   opts.BackupID,
		BackupName: opts.BackupName,
		BackupType: opts.BackupType,
		BackupTime: time.Now(),
	}

	// 添加统计信息
	if opts.BackupStats != nil {
		manifest.TenantCount = int64(opts.BackupStats.TenantCount)
		manifest.UserCount = opts.BackupStats.UserCount
		manifest.AppCount = int64(opts.BackupStats.AppCount)
		manifest.ServiceCount = int64(opts.BackupStats.ComponentCount)
	}

	// V2 统计（K8s资源）
	if opts.K8sStatsV2 != nil {
		manifest.K8sVersion = "v2"
		manifest.NamespaceCount = opts.K8sStatsV2.NamespaceCount
		manifest.DeploymentCount = opts.K8sStatsV2.DeploymentCount
		manifest.StatefulSetCount = opts.K8sStatsV2.StatefulSetCount
		manifest.DaemonSetCount = opts.K8sStatsV2.DaemonSetCount
		manifest.JobCount = opts.K8sStatsV2.JobCount
		manifest.CronJobCount = opts.K8sStatsV2.CronJobCount
		manifest.K8sServiceCount = opts.K8sStatsV2.ServiceCount
		manifest.ConfigMapCount = opts.K8sStatsV2.ConfigMapCount
		manifest.SecretCount = opts.K8sStatsV2.SecretCount
		manifest.PVCCount = opts.K8sStatsV2.PVCCount
		manifest.PVCount = opts.K8sStatsV2.PVCount
	}

	if err := p.writeManifest(backupDir, manifest); err != nil {
		return "", fmt.Errorf("failed to write manifest: %w", err)
	}

	logrus.Info("Generated manifest.json")

	// 4. 打包为tar.gz
	tarGzPath := filepath.Join(p.workDir, opts.BackupID+".tar.gz")
	if err := p.createTarGz(backupDir, tarGzPath); err != nil {
		return "", fmt.Errorf("failed to create tar.gz: %w", err)
	}
	defer os.Remove(tarGzPath) // 上传后删除

	logrus.Infof("Created tar.gz: %s", tarGzPath)

	// 5. 计算checksum
	checksum, err := p.calculateChecksum(tarGzPath)
	if err != nil {
		return "", fmt.Errorf("failed to calculate checksum: %w", err)
	}
	manifest.Checksum = checksum

	logrus.Infof("Calculated checksum: %s", checksum)

	// 6. 获取备份大小
	fileInfo, err := os.Stat(tarGzPath)
	if err != nil {
		return "", fmt.Errorf("failed to get file info: %w", err)
	}
	manifest.BackupSize = fileInfo.Size()

	logrus.Infof("Backup size: %d bytes (%.2f MB)", manifest.BackupSize, float64(manifest.BackupSize)/(1024*1024))

	// 7. 上传到S3（按时间分组路径）
	s3Key, err := p.uploadToS3(tarGzPath, manifest)
	if err != nil {
		return "", fmt.Errorf("failed to upload to S3: %w", err)
	}

	logrus.Infof("Uploaded to S3: %s", s3Key)

	// 8. 更新S3索引
	if err := p.updateS3Index(s3Key, manifest); err != nil {
		return "", fmt.Errorf("failed to update S3 index: %w", err)
	}

	logrus.Info("Updated S3 backup index")
	logrus.Info("Backup packaging completed successfully")

	return s3Key, nil
}

// createBackupDirectory 创建备份目录结构
func (p *BackupPackager) createBackupDirectory(backupDir string) error {
	// 创建主目录
	if err := os.MkdirAll(backupDir, 0755); err != nil {
		return err
	}

	// 创建子目录
	dirs := []string{
		filepath.Join(backupDir, "k8s-resources"),
	}

	for _, dir := range dirs {
		if err := os.MkdirAll(dir, 0755); err != nil {
			return err
		}
	}

	return nil
}

// writeMetadataFiles 写入元数据文件
func (p *BackupPackager) writeMetadataFiles(backupDir string, opts *BackupPackageOptions) error {
	// 复制 Region 数据库 SQL 文件
	if opts.RegionSQLPath != "" {
		destPath := filepath.Join(backupDir, "region_db.sql")
		// 检查源路径和目标路径是否相同，避免自我覆盖导致文件清空
		if opts.RegionSQLPath != destPath {
			if err := p.copyFile(opts.RegionSQLPath, destPath); err != nil {
				return fmt.Errorf("failed to copy Region DB SQL: %w", err)
			}
			logrus.Debugf("Copied Region DB SQL: %s -> %s", opts.RegionSQLPath, destPath)
		} else {
			logrus.Debugf("Region DB SQL already in place: %s", destPath)
		}
	}

	// 复制 Console 数据库 SQL 文件
	if opts.ConsoleSQLPath != "" {
		destPath := filepath.Join(backupDir, "console_db.sql")
		// 检查源路径和目标路径是否相同，避免自我覆盖导致文件清空
		if opts.ConsoleSQLPath != destPath {
			if err := p.copyFile(opts.ConsoleSQLPath, destPath); err != nil {
				return fmt.Errorf("failed to copy Console DB SQL: %w", err)
			}
			logrus.Debugf("Copied Console DB SQL: %s -> %s", opts.ConsoleSQLPath, destPath)
		} else {
			logrus.Debugf("Console DB SQL already in place: %s", destPath)
		}
	}

	// 写入 K8s 资源 - V2 格式（按命名空间组织）
	if opts.K8sResourcesV2 != nil {
		for namespace, yamlContent := range opts.K8sResourcesV2 {
			// 文件名使用命名空间名称
			filename := fmt.Sprintf("%s.yaml", namespace)
			k8sPath := filepath.Join(backupDir, "k8s-resources", filename)

			if err := os.WriteFile(k8sPath, yamlContent, 0644); err != nil {
				return fmt.Errorf("failed to write K8s resources for namespace %s: %w", namespace, err)
			}
			logrus.Debugf("Wrote K8s resources for namespace %s: %s", namespace, k8sPath)
		}
		logrus.Infof("Wrote K8s resources (V2) for %d namespaces", len(opts.K8sResourcesV2))
	}

	return nil
}

// copyFile 复制文件
func (p *BackupPackager) copyFile(src, dst string) error {
	sourceFile, err := os.Open(src)
	if err != nil {
		return err
	}
	defer sourceFile.Close()

	destFile, err := os.Create(dst)
	if err != nil {
		return err
	}
	defer destFile.Close()

	_, err = io.Copy(destFile, sourceFile)
	return err
}

// writeManifest 写入manifest文件
func (p *BackupPackager) writeManifest(backupDir string, manifest *BackupManifest) error {
	manifestPath := filepath.Join(backupDir, "manifest.json")

	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to marshal manifest: %w", err)
	}

	if err := os.WriteFile(manifestPath, data, 0644); err != nil {
		return fmt.Errorf("failed to write manifest file: %w", err)
	}

	return nil
}

// createTarGz 创建tar.gz压缩包
func (p *BackupPackager) createTarGz(sourceDir, targetPath string) error {
	// 创建目标文件
	tarGzFile, err := os.Create(targetPath)
	if err != nil {
		return fmt.Errorf("failed to create tar.gz file: %w", err)
	}
	defer tarGzFile.Close()

	// 创建gzip writer
	gzipWriter := gzip.NewWriter(tarGzFile)
	defer gzipWriter.Close()

	// 创建tar writer
	tarWriter := tar.NewWriter(gzipWriter)
	defer tarWriter.Close()

	// 遍历目录，添加所有文件到tar
	err = filepath.Walk(sourceDir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}

		// 创建tar header
		header, err := tar.FileInfoHeader(info, "")
		if err != nil {
			return fmt.Errorf("failed to create tar header: %w", err)
		}

		// 设置相对路径
		relPath, err := filepath.Rel(sourceDir, path)
		if err != nil {
			return fmt.Errorf("failed to get relative path: %w", err)
		}
		header.Name = relPath

		// 写入header
		if err := tarWriter.WriteHeader(header); err != nil {
			return fmt.Errorf("failed to write tar header: %w", err)
		}

		// 如果是目录，跳过文件内容
		if info.IsDir() {
			return nil
		}

		// 打开文件
		file, err := os.Open(path)
		if err != nil {
			return fmt.Errorf("failed to open file: %w", err)
		}
		defer file.Close()

		// 写入文件内容
		if _, err := io.Copy(tarWriter, file); err != nil {
			return fmt.Errorf("failed to write file to tar: %w", err)
		}

		return nil
	})

	if err != nil {
		return fmt.Errorf("failed to create tar archive: %w", err)
	}

	return nil
}

// calculateChecksum 计算文件SHA256校验和
func (p *BackupPackager) calculateChecksum(filePath string) (string, error) {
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

// uploadToS3 上传到S3（按时间分组路径）
// 路径格式: backups/{year}/{month}/{backup_id}.tar.gz
func (p *BackupPackager) uploadToS3(tarGzPath string, manifest *BackupManifest) (string, error) {
	// 构建S3路径（按年月分组）
	year := manifest.BackupTime.Format("2006")
	month := manifest.BackupTime.Format("01")
	s3Key := fmt.Sprintf("backups/%s/%s/%s.tar.gz", year, month, manifest.BackupID)

	// 上传文件
	if err := p.s3Client.UploadFile(tarGzPath, s3Key); err != nil {
		return "", err
	}

	// 同时上传manifest.json到同一目录
	manifestData, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return "", fmt.Errorf("failed to marshal manifest: %w", err)
	}

	manifestKey := fmt.Sprintf("backups/%s/%s/%s/manifest.json", year, month, manifest.BackupID)
	if err := p.s3Client.PutObject(manifestKey, manifestData); err != nil {
		return "", fmt.Errorf("failed to upload manifest: %w", err)
	}

	return s3Key, nil
}

// updateS3Index 更新S3备份索引
func (p *BackupPackager) updateS3Index(s3Key string, manifest *BackupManifest) error {
	entry := &storage.BackupIndexEntry{
		BackupID:     manifest.BackupID,
		BackupName:   manifest.BackupName,
		BackupType:   manifest.BackupType,
		S3Path:       s3Key,
		BackupSize:   manifest.BackupSize,
		Checksum:     manifest.Checksum,
		TenantCount:  manifest.TenantCount,
		UserCount:    manifest.UserCount,
		AppCount:     manifest.AppCount,
		ServiceCount: manifest.ServiceCount,
		PVCCount:     manifest.PVCCount,
		PVCount:      manifest.PVCount,
		CreatedAt:    manifest.BackupTime,
	}

	return p.s3Client.UpdateBackupIndex(entry)
}

// DeleteBackup 删除备份（从S3和索引中）
func (p *BackupPackager) DeleteBackup(backupID string) error {
	logrus.Infof("Deleting backup: %s", backupID)

	// 从索引获取备份信息
	backups, err := p.s3Client.GetBackupsFromIndex()
	if err != nil {
		return fmt.Errorf("failed to get backups from index: %w", err)
	}

	var s3Path string
	for _, backup := range backups {
		if backup.BackupID == backupID {
			s3Path = backup.S3Path
			break
		}
	}

	if s3Path == "" {
		return fmt.Errorf("backup not found in index: %s", backupID)
	}

	// 删除S3对象（tar.gz和manifest）
	if err := p.s3Client.DeleteObject(s3Path); err != nil {
		logrus.Warnf("Failed to delete backup file: %v", err)
	}

	// 删除manifest.json
	manifestKey := filepath.Dir(s3Path) + "/" + backupID + "/manifest.json"
	if err := p.s3Client.DeleteObject(manifestKey); err != nil {
		logrus.Warnf("Failed to delete manifest: %v", err)
	}

	// 从索引中移除
	if err := p.s3Client.RemoveFromBackupIndex(backupID); err != nil {
		return fmt.Errorf("failed to remove from index: %w", err)
	}

	logrus.Infof("Deleted backup: %s", backupID)
	return nil
}
