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
	logrus.Info("=== Backup Service E2E Test ===")

	// 1. 配置S3客户端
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

	// 2. 创建S3客户端
	s3Client, err := storage.NewS3Client(s3Config)
	if err != nil {
		logrus.Fatalf("Failed to create S3 client: %v", err)
	}
	logrus.Info("✓ S3 client created")

	// 3. 初始化数据库（SQLite测试）
	dbPath := "/tmp/test_backup_service.db"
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

	// 4. 插入测试数据
	if err := insertTestData(database); err != nil {
		logrus.Fatalf("Failed to insert test data: %v", err)
	}
	logrus.Info("✓ Test data inserted")

	// 5. 创建备份服务
	workDir := "/tmp/backup-service-test"
	os.MkdirAll(workDir, 0755)
	defer os.RemoveAll(workDir)

	backupService := service.NewBackupService(service.BackupServiceConfig{
		DB:             database,
		S3Client:       s3Client,
		WorkDir:        workDir,
		StorageID:      "test-storage-1",
		KubeconfigPath: getEnv("KUBECONFIG", ""), // 使用默认kubeconfig
	})
	logrus.Info("✓ Backup service created")

	// 6. 测试1: CreateBackup（全量备份）
	logrus.Info("")
	logrus.Info("=== Test 1: CreateBackup (Full Backup) ===")

	createReq := &service.CreateBackupRequest{
		BackupName: "E2E Test Backup",
		BackupType: "manual",
	}

	createResp, err := backupService.CreateBackup(createReq)
	if err != nil {
		logrus.Fatalf("CreateBackup failed: %v", err)
	}

	logrus.Infof("✓ Backup task created: %s", createResp.BackupID)
	logrus.Infof("  Status: %s", createResp.Status)
	logrus.Infof("  Message: %s", createResp.Message)

	// 等待备份完成
	backupID := createResp.BackupID
	logrus.Info("")
	logrus.Info("Waiting for backup to complete...")

	if err := waitForBackup(database, backupID, 300); err != nil {
		logrus.Fatalf("Backup failed: %v", err)
	}

	// 验证备份结果
	backup, err := database.GetBackup(backupID)
	if err != nil {
		logrus.Fatalf("Failed to get backup: %v", err)
	}

	logrus.Info("")
	logrus.Info("=== Backup Results ===")
	logrus.Infof("✓ Backup ID: %s", backup.BackupID)
	logrus.Infof("✓ Backup Name: %s", backup.BackupName)
	logrus.Infof("✓ Status: %s", backup.Status)
	logrus.Infof("✓ Message: %s", backup.Message)
	logrus.Infof("✓ Storage Path: %s", backup.StoragePath)
	logrus.Infof("✓ Backup Size: %.2f MB", float64(backup.BackupSize)/(1024*1024))
	logrus.Infof("✓ Checksum: %s", backup.Checksum)
	logrus.Infof("✓ Tenant Count: %d", backup.TenantCount)
	logrus.Infof("✓ App Count: %d", backup.AppCount)
	logrus.Infof("✓ Service Count: %d", backup.ServiceCount)
	logrus.Infof("✓ PVC Count: %d", backup.PVCCount)
	logrus.Infof("✓ PV Count: %d", backup.PVCount)

	if backup.Status != "completed" {
		logrus.Fatalf("Backup status is not 'completed': %s", backup.Status)
	}

	// 验证S3索引
	logrus.Info("")
	logrus.Info("=== Verifying S3 Index ===")

	backups, err := s3Client.GetBackupsFromIndex()
	if err != nil {
		logrus.Fatalf("Failed to get backups from index: %v", err)
	}

	var found bool
	for _, b := range backups {
		if b.BackupID == backupID {
			found = true
			logrus.Infof("✓ Backup found in S3 index")
			logrus.Infof("  S3 Path: %s", b.S3Path)
			logrus.Infof("  Size: %.2f MB", float64(b.BackupSize)/(1024*1024))
			logrus.Infof("  Checksum: %s", b.Checksum)
			break
		}
	}

	if !found {
		logrus.Fatalf("Backup not found in S3 index!")
	}

	// 验证备份文件存在
	exists, err := s3Client.ObjectExists(backup.StoragePath)
	if err != nil {
		logrus.Fatalf("Failed to check S3 object: %v", err)
	}
	if !exists {
		logrus.Fatalf("Backup file not found in S3: %s", backup.StoragePath)
	}
	logrus.Infof("✓ Backup file exists in S3: %s", backup.StoragePath)

	// 验证事件日志
	events, err := database.GetBackupEvents(backupID)
	if err != nil {
		logrus.Warnf("Failed to get backup events: %v", err)
	} else {
		logrus.Info("")
		logrus.Info("=== Backup Events ===")
		for i, event := range events {
			logrus.Infof("%d. [%s] %s - %s",
				i+1,
				event.CreatedAt.Format("15:04:05"),
				event.EventType,
				event.Message)
		}
	}

	// 7. 测试2: UploadBackup（上传备份）
	logrus.Info("")
	logrus.Info("=== Test 2: UploadBackup (Upload Existing Backup) ===")

	// 下载刚创建的备份用于测试上传
	testBackupPath := "/tmp/test_upload_backup.tar.gz"
	defer os.Remove(testBackupPath)

	logrus.Info("Downloading backup for upload test...")
	if err := s3Client.DownloadFile(backup.StoragePath, testBackupPath); err != nil {
		logrus.Fatalf("Failed to download backup: %v", err)
	}
	logrus.Info("✓ Test backup file downloaded")

	uploadReq := &service.UploadBackupRequest{
		BackupName:   "Uploaded E2E Test Backup",
		BackupType:   "upload",
		FilePath:     testBackupPath,
		UploadSource: "E2E Test",
	}

	uploadResp, err := backupService.UploadBackup(uploadReq)
	if err != nil {
		logrus.Fatalf("UploadBackup failed: %v", err)
	}

	logrus.Infof("✓ Upload task created: %s", uploadResp.BackupID)
	logrus.Infof("  Status: %s", uploadResp.Status)
	logrus.Infof("  Message: %s", uploadResp.Message)

	// 等待上传完成
	uploadBackupID := uploadResp.BackupID
	logrus.Info("")
	logrus.Info("Waiting for upload to complete...")

	if err := waitForBackup(database, uploadBackupID, 120); err != nil {
		logrus.Fatalf("Upload failed: %v", err)
	}

	// 验证上传结果
	uploadedBackup, err := database.GetBackup(uploadBackupID)
	if err != nil {
		logrus.Fatalf("Failed to get uploaded backup: %v", err)
	}

	logrus.Info("")
	logrus.Info("=== Upload Results ===")
	logrus.Infof("✓ Backup ID: %s", uploadedBackup.BackupID)
	logrus.Infof("✓ Backup Name: %s", uploadedBackup.BackupName)
	logrus.Infof("✓ Status: %s", uploadedBackup.Status)
	logrus.Infof("✓ Storage Path: %s", uploadedBackup.StoragePath)
	logrus.Infof("✓ Backup Size: %.2f MB", float64(uploadedBackup.BackupSize)/(1024*1024))
	logrus.Infof("✓ Checksum: %s", uploadedBackup.Checksum)

	if uploadedBackup.Status != "completed" {
		logrus.Fatalf("Upload status is not 'completed': %s", uploadedBackup.Status)
	}

	// 验证上传的备份在S3索引中
	backups, err = s3Client.GetBackupsFromIndex()
	if err != nil {
		logrus.Fatalf("Failed to get backups from index: %v", err)
	}

	found = false
	for _, b := range backups {
		if b.BackupID == uploadBackupID {
			found = true
			logrus.Info("✓ Uploaded backup found in S3 index")
			break
		}
	}

	if !found {
		logrus.Fatalf("Uploaded backup not found in S3 index!")
	}

	// 8. 总结
	logrus.Info("")
	logrus.Info("=== Test Summary ===")
	logrus.Info("✓ Test 1: CreateBackup (Full Backup) - PASSED")
	logrus.Info("✓ Test 2: UploadBackup (Upload Existing Backup) - PASSED")
	logrus.Info("")
	logrus.Infof("Total backups in S3 index: %d", len(backups))
	logrus.Info("")
	logrus.Info("=== All Tests Passed ===")

	// 清理提示
	logrus.Info("")
	logrus.Info("Cleanup:")
	logrus.Infof("  - Test database: %s", dbPath)
	logrus.Infof("  - Backup 1 S3 path: %s", backup.StoragePath)
	logrus.Infof("  - Backup 2 S3 path: %s", uploadedBackup.StoragePath)
}

// insertTestData 插入测试数据
func insertTestData(database *db.Database) error {
	// 插入租户
	tenant := &db.Tenant{
		TenantID:   "test-tenant-1",
		TenantName: "Test Tenant 1",
		Namespace:  "test-ns-1",
		CreatedAt:  time.Now(),
	}
	if err := database.CreateTenant(tenant); err != nil {
		return err
	}

	// 插入应用
	app := &db.Application{
		AppID:      "test-app-1",
		TenantID:   "test-tenant-1",
		AppName:    "Test App 1",
		AppType:    "rainbond",
		Version:    "1.0",
		K8sApp:     "test-k8s-app-1",
		CreatedAt:  time.Now(),
	}
	if err := database.CreateApplication(app); err != nil {
		return err
	}

	// 插入组件
	service1 := &db.Service{
		ServiceID:   "test-service-1",
		TenantID:    "test-tenant-1",
		AppID:       "test-app-1",
		ServiceName: "Test Service 1",
		ServiceType: "web",
		Image:       "nginx:latest",
		CreatedAt:   time.Now(),
	}
	if err := database.CreateService(service1); err != nil {
		return err
	}

	service2 := &db.Service{
		ServiceID:   "test-service-2",
		TenantID:    "test-tenant-1",
		AppID:       "test-app-1",
		ServiceName: "Test Service 2",
		ServiceType: "database",
		Image:       "mysql:8.0",
		CreatedAt:   time.Now(),
	}
	if err := database.CreateService(service2); err != nil {
		return err
	}

	logrus.Info("  Inserted: 1 tenant, 1 app, 2 services")
	return nil
}

// waitForBackup 等待备份完成
func waitForBackup(database *db.Database, backupID string, timeoutSeconds int) error {
	timeout := time.After(time.Duration(timeoutSeconds) * time.Second)
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()

	lastProgress := -1
	for {
		select {
		case <-timeout:
			return fmt.Errorf("timeout waiting for backup to complete")
		case <-ticker.C:
			backup, err := database.GetBackup(backupID)
			if err != nil {
				return fmt.Errorf("failed to get backup status: %w", err)
			}

			// 显示进度（如果有变化）
			if backup.Message != "" && lastProgress != len(backup.Message) {
				logrus.Infof("  [%s] %s", backup.Status, backup.Message)
				lastProgress = len(backup.Message)
			}

			if backup.Status == "completed" {
				logrus.Info("✓ Backup completed successfully")
				return nil
			}

			if backup.Status == "failed" {
				return fmt.Errorf("backup failed: %s", backup.Message)
			}
		}
	}
}

// getEnv 获取环境变量或使用默认值
func getEnv(key, defaultValue string) string {
	value := os.Getenv(key)
	if value == "" {
		return defaultValue
	}
	return value
}
