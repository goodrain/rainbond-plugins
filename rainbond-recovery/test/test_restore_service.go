//go:build ignore
// +build ignore

package main

import (
	"fmt"
	"os"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/db"
	"github.com/goodrain/rainbond-recovery/pkg/service"
	"github.com/goodrain/rainbond-recovery/pkg/storage"
	"github.com/sirupsen/logrus"
)

func main() {
	logrus.SetLevel(logrus.InfoLevel)
	logrus.Info("=== Restore Service Test ===")

	// 1. 配置 S3 客户端
	s3Config := storage.S3Config{
		Endpoint:  getEnv("S3_ENDPOINT", "http://localhost:9000"),
		Bucket:    getEnv("S3_BUCKET", "rainbond-backups"),
		AccessKey: getEnv("S3_ACCESS_KEY", "minioadmin"),
		SecretKey: getEnv("S3_SECRET_KEY", "minioadmin"),
		Region:    getEnv("S3_REGION", "us-east-1"),
	}

	logrus.Info("=== Configuration ===")
	logrus.Infof("S3 Endpoint: %s", s3Config.Endpoint)
	logrus.Infof("S3 Bucket: %s", s3Config.Bucket)
	logrus.Info("")

	// 2. 创建 S3 客户端
	s3Client, err := storage.NewS3Client(s3Config)
	if err != nil {
		logrus.Fatalf("Failed to create S3 client: %v", err)
	}
	logrus.Info("✓ S3 client created")

	// 3. 初始化数据库（SQLite测试）
	dbPath := "/tmp/test_restore_service.db"
	os.Remove(dbPath) // 清理旧数据库
	database, err := db.NewDatabase("sqlite", fmt.Sprintf("file:%s?cache=shared&mode=rwc", dbPath))
	if err != nil {
		logrus.Fatalf("Failed to create database: %v", err)
	}
	defer database.Close()

	if err := database.AutoMigrate(); err != nil {
		logrus.Fatalf("Failed to migrate database: %v", err)
	}
	logrus.Info("✓ Database initialized")

	// 4. 列出可用备份
	logrus.Info("")
	logrus.Info("=== Listing Available Backups ===")

	restoreService := service.NewRestoreService(service.RestoreServiceConfig{
		DB:       database,
		S3Client: s3Client,
		WorkDir:  "/tmp/restore-test",
	})

	backups, err := restoreService.ListAvailableBackups()
	if err != nil {
		logrus.Fatalf("Failed to list backups: %v", err)
	}

	if len(backups) == 0 {
		logrus.Fatal("No backups found. Please run test_backup_service.go first to create a backup.")
	}

	logrus.Infof("Found %d backup(s):", len(backups))
	for i, backup := range backups {
		logrus.Infof("%d. %s (%s)", i+1, backup.BackupName, backup.BackupID)
		logrus.Infof("   Created: %s", backup.CreatedAt.Format("2006-01-02 15:04:05"))
		logrus.Infof("   Size: %.2f MB", float64(backup.BackupSize)/(1024*1024))
		logrus.Infof("   S3 Path: %s", backup.S3Path)
	}

	// 选择第一个备份进行测试
	testBackup := backups[0]
	logrus.Info("")
	logrus.Infof("Using backup for test: %s (%s)", testBackup.BackupName, testBackup.BackupID)

	// 5. 在数据库中创建备份记录（模拟已有备份）
	dbBackup := &db.Backup{
		BackupID:    testBackup.BackupID,
		BackupName:  testBackup.BackupName,
		BackupType:  testBackup.BackupType,
		Status:      "completed",
		StorageID:   "test-storage",
		StoragePath: testBackup.S3Path,
		BackupSize:  testBackup.BackupSize,
		Checksum:    testBackup.Checksum,
		CreatedAt:   testBackup.CreatedAt,
		UpdatedAt:   time.Now(),
	}

	if err := database.CreateBackup(dbBackup); err != nil {
		logrus.Fatalf("Failed to create backup record: %v", err)
	}
	logrus.Info("✓ Backup record created in database")

	// 6. 测试1: 从 S3 下载并解析备份
	logrus.Info("")
	logrus.Info("=== Test 1: Download and Parse Backup from S3 ===")

	req := &service.DownloadAndParseBackupRequest{
		BackupID: testBackup.BackupID,
	}

	content, err := restoreService.DownloadAndParseBackup(req)
	if err != nil {
		logrus.Fatalf("Failed to download and parse backup: %v", err)
	}

	logrus.Info("")
	logrus.Info("=== Backup Content ===")
	logrus.Infof("✓ Manifest Version: %s", content.Manifest.Version)
	logrus.Infof("✓ Backup ID: %s", content.Manifest.BackupID)
	logrus.Infof("✓ Backup Name: %s", content.Manifest.BackupName)
	logrus.Infof("✓ Backup Type: %s", content.Manifest.BackupType)
	logrus.Infof("✓ Backup Time: %s", content.Manifest.BackupTime.Format("2006-01-02 15:04:05"))
	logrus.Infof("✓ Checksum: %s", content.Checksum)
	logrus.Infof("✓ Backup Path: %s", content.BackupPath)

	logrus.Info("")
	logrus.Info("=== Statistics ===")
	logrus.Infof("✓ Tenant Count: %d", content.Manifest.TenantCount)
	logrus.Infof("✓ App Count: %d", content.Manifest.AppCount)
	logrus.Infof("✓ Service Count: %d", content.Manifest.ServiceCount)
	logrus.Infof("✓ PVC Count: %d", content.Manifest.PVCCount)
	logrus.Infof("✓ PV Count: %d", content.Manifest.PVCount)
	logrus.Infof("✓ Backup Size: %d bytes (%.2f MB)", content.Manifest.BackupSize, float64(content.Manifest.BackupSize)/(1024*1024))

	logrus.Info("")
	logrus.Info("=== Content Details ===")
	if content.MetadataJSON != nil {
		logrus.Infof("✓ Metadata JSON: %d bytes", len(content.MetadataJSON))
	} else {
		logrus.Warn("  Metadata JSON: not found")
	}

	if content.K8sResourcesYAML != nil {
		logrus.Infof("✓ K8s Resources YAML: %d bytes", len(content.K8sResourcesYAML))
	} else {
		logrus.Warn("  K8s Resources YAML: not found")
	}

	// 7. 验证备份完整性
	logrus.Info("")
	logrus.Info("=== Validating Backup Integrity ===")

	if err := restoreService.ValidateBackupIntegrity(content, testBackup.Checksum); err != nil {
		logrus.Fatalf("Backup integrity validation failed: %v", err)
	}
	logrus.Info("✓ Backup integrity validated successfully")

	// 8. 测试2: 从本地文件解析备份
	logrus.Info("")
	logrus.Info("=== Test 2: Parse Local Backup File ===")

	// 使用刚下载的文件
	localContent, err := restoreService.ParseLocalBackup(content.SourcePath)
	if err != nil {
		logrus.Fatalf("Failed to parse local backup: %v", err)
	}

	logrus.Info("✓ Local backup parsed successfully")
	logrus.Infof("  Backup ID: %s", localContent.Manifest.BackupID)
	logrus.Infof("  Backup Name: %s", localContent.Manifest.BackupName)
	logrus.Infof("  Checksum: %s", localContent.Checksum)

	// 验证两次解析结果一致
	if content.Checksum != localContent.Checksum {
		logrus.Fatalf("Checksum mismatch between S3 and local parse!")
	}
	logrus.Info("✓ Checksums match between S3 and local parse")

	// 9. 检查文件结构
	logrus.Info("")
	logrus.Info("=== Backup File Structure ===")

	// 列出备份目录中的文件
	files := []string{
		"manifest.json",
		"metadata/platform_metadata.json",
		"k8s-resources/pv-pvc.yaml",
	}

	for _, file := range files {
		fullPath := fmt.Sprintf("%s/%s", content.BackupPath, file)
		if _, err := os.Stat(fullPath); err == nil {
			info, _ := os.Stat(fullPath)
			logrus.Infof("✓ %s (%d bytes)", file, info.Size())
		} else {
			logrus.Warnf("  %s (not found)", file)
		}
	}

	// 10. 清理（先清理本地解析的内容）
	logrus.Info("")
	logrus.Info("=== Cleanup ===")

	if err := restoreService.CleanupBackupContent(localContent); err != nil {
		logrus.Warnf("Failed to cleanup local content: %v", err)
	} else {
		logrus.Info("✓ Local content cleaned up")
	}

	if err := restoreService.CleanupBackupContent(content); err != nil {
		logrus.Warnf("Failed to cleanup content: %v", err)
	} else {
		logrus.Info("✓ Backup content cleaned up")
	}

	// 11. 总结
	logrus.Info("")
	logrus.Info("=== Test Summary ===")
	logrus.Info("✓ Test 1: Download and Parse from S3 - PASSED")
	logrus.Info("✓ Test 2: Parse Local Backup File - PASSED")
	logrus.Info("✓ Backup Integrity Validation - PASSED")
	logrus.Info("✓ Checksum Verification - PASSED")
	logrus.Info("")
	logrus.Info("=== All Tests Passed ===")

	logrus.Info("")
	logrus.Info("Cleanup:")
	logrus.Infof("  - Test database: %s", dbPath)
}

// getEnv 获取环境变量或使用默认值
func getEnv(key, defaultValue string) string {
	value := os.Getenv(key)
	if value == "" {
		return defaultValue
	}
	return value
}
