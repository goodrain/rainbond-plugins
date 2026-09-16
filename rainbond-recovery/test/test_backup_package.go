//go:build ignore
// +build ignore

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/google/uuid"
	"github.com/sirupsen/logrus"
)

func main() {
	logrus.SetLevel(logrus.InfoLevel)
	logrus.Info("=== Backup Packaging Test ===")

	// 1. 配置 S3 客户端
	s3Config := storage.S3Config{
		Endpoint:  os.Getenv("S3_ENDPOINT"),   // e.g., "http://localhost:9000"
		Bucket:    os.Getenv("S3_BUCKET"),     // e.g., "rainbond-backups"
		AccessKey: os.Getenv("S3_ACCESS_KEY"), // e.g., "minioadmin"
		SecretKey: os.Getenv("S3_SECRET_KEY"), // e.g., "minioadmin"
		Region:    os.Getenv("S3_REGION"),     // e.g., "us-east-1"
	}

	// 检查必需的环境变量
	if s3Config.Endpoint == "" || s3Config.Bucket == "" ||
		s3Config.AccessKey == "" || s3Config.SecretKey == "" {
		logrus.Error("Missing required S3 configuration. Please set:")
		logrus.Error("  S3_ENDPOINT    - S3 endpoint URL (e.g., http://localhost:9000)")
		logrus.Error("  S3_BUCKET      - S3 bucket name (e.g., rainbond-backups)")
		logrus.Error("  S3_ACCESS_KEY  - S3 access key")
		logrus.Error("  S3_SECRET_KEY  - S3 secret key")
		logrus.Error("  S3_REGION      - S3 region (optional, default: us-east-1)")
		os.Exit(1)
	}

	if s3Config.Region == "" {
		s3Config.Region = "us-east-1"
	}

	logrus.Infof("S3 Configuration:")
	logrus.Infof("  Endpoint: %s", s3Config.Endpoint)
	logrus.Infof("  Bucket: %s", s3Config.Bucket)
	logrus.Infof("  Region: %s", s3Config.Region)

	// 2. 创建 S3 客户端
	s3Client, err := storage.NewS3Client(s3Config)
	if err != nil {
		logrus.Fatalf("Failed to create S3 client: %v", err)
	}
	logrus.Info("✓ S3 client created")

	// 3. 创建临时工作目录
	workDir, err := os.MkdirTemp("", "backup-test-*")
	if err != nil {
		logrus.Fatalf("Failed to create temp dir: %v", err)
	}
	defer os.RemoveAll(workDir)
	logrus.Infof("✓ Work directory: %s", workDir)

	// 4. 创建 BackupPackager
	packager := service.NewBackupPackager(workDir, s3Client, "test-storage-1")
	logrus.Info("✓ BackupPackager created")

	// 5. 准备测试数据
	backupID := fmt.Sprintf("backup-%s", uuid.New().String()[:8])
	backupName := "Test Backup " + time.Now().Format("2006-01-02 15:04:05")

	// 创建模拟的元数据 JSON
	metadataJSON, err := json.MarshalIndent(map[string]interface{}{
		"tenants": []map[string]interface{}{
			{
				"tenant_id":   "test-tenant-1",
				"tenant_name": "Test Tenant 1",
			},
		},
		"applications": []map[string]interface{}{
			{
				"app_id":   "app-1",
				"app_name": "Test App 1",
			},
		},
		"services": []map[string]interface{}{
			{
				"service_id":   "service-1",
				"service_name": "Test Service 1",
			},
		},
	}, "", "  ")
	if err != nil {
		logrus.Fatalf("Failed to create metadata JSON: %v", err)
	}

	// 创建模拟的 K8s 资源 YAML
	k8sYAML := []byte(`---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: test-pvc
  namespace: default
spec:
  accessModes:
  - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
---
apiVersion: v1
kind: PersistentVolume
metadata:
  name: test-pv
spec:
  capacity:
    storage: 1Gi
  accessModes:
  - ReadWriteOnce
`)

	// 创建统计信息
	metadataStats := &service.ExportStats{
		TenantCount:      1,
		ApplicationCount: 1,
		ServiceCount:     1,
	}

	k8sStats := &service.K8sExportStats{
		PVCCount: 1,
		PVCount:  1,
	}

	// 6. 打包备份
	opts := &service.BackupPackageOptions{
		BackupID:         backupID,
		BackupName:       backupName,
		BackupType:       "manual",
		MetadataJSON:     metadataJSON,
		K8sResourcesYAML: k8sYAML,
		MetadataStats:    metadataStats,
		K8sStats:         k8sStats,
	}

	logrus.Info("")
	logrus.Info("=== Starting Backup Packaging ===")
	s3Key, err := packager.PackageBackup(opts)
	if err != nil {
		logrus.Fatalf("Failed to package backup: %v", err)
	}

	logrus.Info("")
	logrus.Info("=== Backup Packaging Completed ===")
	logrus.Infof("✓ Backup ID: %s", backupID)
	logrus.Infof("✓ Backup Name: %s", backupName)
	logrus.Infof("✓ S3 Key: %s", s3Key)

	// 7. 验证 S3 索引
	logrus.Info("")
	logrus.Info("=== Verifying S3 Index ===")

	backups, err := s3Client.GetBackupsFromIndex()
	if err != nil {
		logrus.Fatalf("Failed to get backups from index: %v", err)
	}

	logrus.Infof("✓ Total backups in index: %d", len(backups))

	// 查找刚创建的备份
	var found *storage.BackupIndexEntry
	for _, backup := range backups {
		if backup.BackupID == backupID {
			found = backup
			break
		}
	}

	if found == nil {
		logrus.Fatalf("Backup not found in index: %s", backupID)
	}

	logrus.Info("✓ Backup found in index:")
	logrus.Infof("  - Backup ID: %s", found.BackupID)
	logrus.Infof("  - Backup Name: %s", found.BackupName)
	logrus.Infof("  - Backup Type: %s", found.BackupType)
	logrus.Infof("  - S3 Path: %s", found.S3Path)
	logrus.Infof("  - Size: %d bytes (%.2f MB)", found.BackupSize, float64(found.BackupSize)/(1024*1024))
	logrus.Infof("  - Checksum: %s", found.Checksum)
	logrus.Infof("  - Tenant Count: %d", found.TenantCount)
	logrus.Infof("  - App Count: %d", found.AppCount)
	logrus.Infof("  - Service Count: %d", found.ServiceCount)
	logrus.Infof("  - PVC Count: %d", found.PVCCount)
	logrus.Infof("  - PV Count: %d", found.PVCount)
	logrus.Infof("  - Created At: %s", found.CreatedAt.Format("2006-01-02 15:04:05"))

	// 8. 验证 S3 路径结构
	expectedPathPrefix := "backups/" + time.Now().Format("2006/01")
	if len(s3Key) < len(expectedPathPrefix) || s3Key[:len(expectedPathPrefix)] != expectedPathPrefix {
		logrus.Warnf("S3 path format unexpected: %s", s3Key)
	} else {
		logrus.Infof("✓ S3 path structure correct: %s", s3Key)
	}

	// 9. 验证备份文件存在
	exists, err := s3Client.ObjectExists(s3Key)
	if err != nil {
		logrus.Fatalf("Failed to check backup file: %v", err)
	}
	if !exists {
		logrus.Fatalf("Backup file not found in S3: %s", s3Key)
	}
	logrus.Infof("✓ Backup file exists in S3: %s", s3Key)

	// 10. 验证 manifest.json 存在
	manifestKey := filepath.Dir(s3Key) + "/" + backupID + "/manifest.json"
	exists, err = s3Client.ObjectExists(manifestKey)
	if err != nil {
		logrus.Fatalf("Failed to check manifest file: %v", err)
	}
	if !exists {
		logrus.Fatalf("Manifest file not found in S3: %s", manifestKey)
	}
	logrus.Infof("✓ Manifest file exists in S3: %s", manifestKey)

	// 11. 列出所有备份
	logrus.Info("")
	logrus.Info("=== All Backups in Index ===")
	for i, backup := range backups {
		logrus.Infof("%d. %s (%s) - %s - %.2f MB",
			i+1,
			backup.BackupName,
			backup.BackupID,
			backup.CreatedAt.Format("2006-01-02 15:04:05"),
			float64(backup.BackupSize)/(1024*1024))
	}

	// 12. 测试索引重建功能
	logrus.Info("")
	logrus.Info("=== Testing Index Rebuild ===")
	err = s3Client.RebuildBackupIndex("backups/")
	if err != nil {
		logrus.Fatalf("Failed to rebuild index: %v", err)
	}
	logrus.Info("✓ Index rebuilt successfully")

	// 再次获取备份列表验证
	backupsAfterRebuild, err := s3Client.GetBackupsFromIndex()
	if err != nil {
		logrus.Fatalf("Failed to get backups after rebuild: %v", err)
	}
	logrus.Infof("✓ Backups after rebuild: %d", len(backupsAfterRebuild))

	logrus.Info("")
	logrus.Info("=== Test Completed Successfully ===")
	logrus.Info("")
	logrus.Info("Cleanup:")
	logrus.Infof("  - To delete the test backup, run:")
	logrus.Infof("    packager.DeleteBackup(\"%s\")", backupID)
	logrus.Info("")
}
