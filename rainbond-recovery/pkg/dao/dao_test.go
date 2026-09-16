package dao

import (
	"testing"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/models"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func timePtr(t time.Time) *time.Time {
	return &t
}

// setupTestDB 创建测试数据库
func setupTestDB(t *testing.T) *gorm.DB {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatalf("Failed to connect to test database: %v", err)
	}

	// 自动迁移
	err = db.AutoMigrate(
		&models.S3Storage{},
		&models.Backup{},
		&models.RestoreTask{},
	)
	if err != nil {
		t.Fatalf("Failed to migrate test database: %v", err)
	}

	return db
}

// TestS3StorageDao 测试S3存储配置CRUD操作
func TestS3StorageDao(t *testing.T) {
	db := setupTestDB(t)
	dao := NewS3StorageDao(db)

	t.Run("Create", func(t *testing.T) {
		storage := &models.S3Storage{
			StorageID:   "storage-001",
			StorageName: "Test Storage",
			Endpoint:    "https://s3.amazonaws.com",
			Bucket:      "test-bucket",
			AccessKey:   "test-access-key",
			SecretKey:   "test-secret-key",
			Region:      "us-east-1",
			IsDefault:   true,
			Enabled:     true,
		}

		err := dao.Create(storage)
		if err != nil {
			t.Errorf("Failed to create storage: %v", err)
		}

		if storage.ID == 0 {
			t.Error("Expected storage ID to be set after creation")
		}
	})

	t.Run("GetByID", func(t *testing.T) {
		storage, err := dao.GetByID(1)
		if err != nil {
			t.Errorf("Failed to get storage: %v", err)
		}

		if storage.StorageID != "storage-001" {
			t.Errorf("Expected StorageID storage-001, got %s", storage.StorageID)
		}
	})

	t.Run("GetByStorageID", func(t *testing.T) {
		storage, err := dao.GetByStorageID("storage-001")
		if err != nil {
			t.Errorf("Failed to get storage by storage_id: %v", err)
		}

		if storage.StorageName != "Test Storage" {
			t.Errorf("Expected StorageName 'Test Storage', got %s", storage.StorageName)
		}
	})

	t.Run("List", func(t *testing.T) {
		storages, err := dao.List()
		if err != nil {
			t.Errorf("Failed to list storages: %v", err)
		}

		if len(storages) != 1 {
			t.Errorf("Expected 1 storage, got %d", len(storages))
		}
	})

	t.Run("ListEnabled", func(t *testing.T) {
		storages, err := dao.ListEnabled()
		if err != nil {
			t.Errorf("Failed to list enabled storages: %v", err)
		}

		if len(storages) != 1 {
			t.Errorf("Expected 1 enabled storage, got %d", len(storages))
		}
	})

	t.Run("Update", func(t *testing.T) {
		storage, _ := dao.GetByStorageID("storage-001")
		storage.StorageName = "Updated Storage"

		err := dao.Update(storage)
		if err != nil {
			t.Errorf("Failed to update storage: %v", err)
		}

		updated, _ := dao.GetByStorageID("storage-001")
		if updated.StorageName != "Updated Storage" {
			t.Errorf("Expected StorageName 'Updated Storage', got %s", updated.StorageName)
		}
	})

	t.Run("Delete", func(t *testing.T) {
		err := dao.Delete(1)
		if err != nil {
			t.Errorf("Failed to delete storage: %v", err)
		}

		_, err = dao.GetByID(1)
		if err == nil {
			t.Error("Expected error when getting deleted storage")
		}
	})
}

// TestBackupDao 测试备份记录CRUD和查询
func TestBackupDao(t *testing.T) {
	db := setupTestDB(t)
	dao := NewBackupDao(db)

	t.Run("Create", func(t *testing.T) {
		backup := &models.Backup{
			BackupID:       "backup-001",
			BackupName:     "Test Backup",
			BackupType:     "manual",
			SourceType:     "s3",
			Status:         "pending",
			StorageID:      "storage-001",
			S3Path:         "backups/2026/01/backup-001/backup.tar.gz",
			BackupSize:     1024000,
			TenantCount:    5,
			AppCount:       10,
			ComponentCount: 20,
			StartTime:      timePtr(time.Now()),
		}

		err := dao.Create(backup)
		if err != nil {
			t.Errorf("Failed to create backup: %v", err)
		}

		if backup.ID == 0 {
			t.Error("Expected backup ID to be set after creation")
		}
	})

	t.Run("CreateUploadBackup", func(t *testing.T) {
		backup := &models.Backup{
			BackupID:   "backup-002",
			BackupName: "Uploaded Backup",
			BackupType: "upload",
			SourceType: "upload",
			Status:     "completed",
			LocalPath:  "/data/backups/uploaded/backup-002/backup.tar.gz",
			BackupSize: 2048000,
			StartTime:  timePtr(time.Now()),
			EndTime:    timePtr(time.Now()),
		}

		err := dao.Create(backup)
		if err != nil {
			t.Errorf("Failed to create upload backup: %v", err)
		}
	})

	t.Run("GetByID", func(t *testing.T) {
		backup, err := dao.GetByID(1)
		if err != nil {
			t.Errorf("Failed to get backup: %v", err)
		}

		if backup.BackupID != "backup-001" {
			t.Errorf("Expected BackupID backup-001, got %s", backup.BackupID)
		}
	})

	t.Run("GetByBackupID", func(t *testing.T) {
		backup, err := dao.GetByBackupID("backup-001")
		if err != nil {
			t.Errorf("Failed to get backup by backup_id: %v", err)
		}

		if backup.BackupName != "Test Backup" {
			t.Errorf("Expected BackupName 'Test Backup', got %s", backup.BackupName)
		}
	})

	t.Run("List", func(t *testing.T) {
		backups, err := dao.List(0, 10)
		if err != nil {
			t.Errorf("Failed to list backups: %v", err)
		}

		if len(backups) != 2 {
			t.Errorf("Expected 2 backups, got %d", len(backups))
		}
	})

	t.Run("ListBySourceType", func(t *testing.T) {
		backups, err := dao.ListBySourceType("s3", 0, 10)
		if err != nil {
			t.Errorf("Failed to list s3 backups: %v", err)
		}

		if len(backups) != 1 {
			t.Errorf("Expected 1 s3 backup, got %d", len(backups))
		}

		backups, err = dao.ListBySourceType("upload", 0, 10)
		if err != nil {
			t.Errorf("Failed to list upload backups: %v", err)
		}

		if len(backups) != 1 {
			t.Errorf("Expected 1 upload backup, got %d", len(backups))
		}
	})

	t.Run("ListByStatus", func(t *testing.T) {
		backups, err := dao.ListByStatus("pending", 0, 10)
		if err != nil {
			t.Errorf("Failed to list pending backups: %v", err)
		}

		if len(backups) != 1 {
			t.Errorf("Expected 1 pending backup, got %d", len(backups))
		}
	})

	t.Run("UpdateStatus", func(t *testing.T) {
		err := dao.UpdateStatus("backup-001", "running", "")
		if err != nil {
			t.Errorf("Failed to update backup status: %v", err)
		}

		backup, _ := dao.GetByBackupID("backup-001")
		if backup.Status != "running" {
			t.Errorf("Expected Status 'running', got %s", backup.Status)
		}
	})

	t.Run("UpdateStatusWithError", func(t *testing.T) {
		err := dao.UpdateStatus("backup-001", "failed", "Test error message")
		if err != nil {
			t.Errorf("Failed to update backup status with error: %v", err)
		}

		backup, _ := dao.GetByBackupID("backup-001")
		if backup.Status != "failed" {
			t.Errorf("Expected Status 'failed', got %s", backup.Status)
		}
		if backup.ErrorMessage != "Test error message" {
			t.Errorf("Expected ErrorMessage 'Test error message', got %s", backup.ErrorMessage)
		}
	})

	t.Run("Update", func(t *testing.T) {
		backup, _ := dao.GetByBackupID("backup-001")
		backup.BackupSize = 2048000

		err := dao.Update(backup)
		if err != nil {
			t.Errorf("Failed to update backup: %v", err)
		}

		updated, _ := dao.GetByBackupID("backup-001")
		if updated.BackupSize != 2048000 {
			t.Errorf("Expected BackupSize 2048000, got %d", updated.BackupSize)
		}
	})

	t.Run("Delete", func(t *testing.T) {
		err := dao.Delete(1)
		if err != nil {
			t.Errorf("Failed to delete backup: %v", err)
		}

		_, err = dao.GetByID(1)
		if err == nil {
			t.Error("Expected error when getting deleted backup")
		}
	})
}

// TestRestoreTaskDao 测试恢复任务CRUD和状态更新
func TestRestoreTaskDao(t *testing.T) {
	db := setupTestDB(t)
	dao := NewRestoreTaskDao(db)

	t.Run("Create", func(t *testing.T) {
		task := &models.RestoreTask{
			RestoreID:         "restore-001",
			BackupID:          "backup-001",
			Status:            "pending",
			TargetRegionID:    "test-cluster",
			EventID:           "event-001",
			StartTime:         timePtr(time.Now()),
		}

		err := dao.Create(task)
		if err != nil {
			t.Errorf("Failed to create restore task: %v", err)
		}

		if task.ID == 0 {
			t.Error("Expected task ID to be set after creation")
		}
	})

	t.Run("GetByID", func(t *testing.T) {
		task, err := dao.GetByID(1)
		if err != nil {
			t.Errorf("Failed to get restore task: %v", err)
		}

		if task.RestoreID != "restore-001" {
			t.Errorf("Expected RestoreID restore-001, got %s", task.RestoreID)
		}
	})

	t.Run("GetByRestoreID", func(t *testing.T) {
		task, err := dao.GetByRestoreID("restore-001")
		if err != nil {
			t.Errorf("Failed to get restore task by restore_id: %v", err)
		}

		if task.BackupID != "backup-001" {
			t.Errorf("Expected BackupID backup-001, got %s", task.BackupID)
		}
	})

	t.Run("List", func(t *testing.T) {
		tasks, err := dao.List(0, 10)
		if err != nil {
			t.Errorf("Failed to list restore tasks: %v", err)
		}

		if len(tasks) != 1 {
			t.Errorf("Expected 1 task, got %d", len(tasks))
		}
	})

	t.Run("ListByBackupID", func(t *testing.T) {
		tasks, err := dao.ListByBackupID("backup-001")
		if err != nil {
			t.Errorf("Failed to list tasks by backup_id: %v", err)
		}

		if len(tasks) != 1 {
			t.Errorf("Expected 1 task, got %d", len(tasks))
		}
	})

	t.Run("UpdateStatus", func(t *testing.T) {
		err := dao.UpdateStatus("restore-001", "running", "")
		if err != nil {
			t.Errorf("Failed to update task status: %v", err)
		}

		task, _ := dao.GetByRestoreID("restore-001")
		if task.Status != "running" {
			t.Errorf("Expected Status 'running', got %s", task.Status)
		}
	})

	t.Run("UpdateStatusWithError", func(t *testing.T) {
		err := dao.UpdateStatus("restore-001", "failed", "Test restore error")
		if err != nil {
			t.Errorf("Failed to update task status with error: %v", err)
		}

		task, _ := dao.GetByRestoreID("restore-001")
		if task.Status != "failed" {
			t.Errorf("Expected Status 'failed', got %s", task.Status)
		}
		if task.ErrorMessage != "Test restore error" {
			t.Errorf("Expected ErrorMessage 'Test restore error', got %s", task.ErrorMessage)
		}
	})

	t.Run("Update", func(t *testing.T) {
		task, _ := dao.GetByRestoreID("restore-001")
		task.EndTime = timePtr(time.Now())

		err := dao.Update(task)
		if err != nil {
			t.Errorf("Failed to update task: %v", err)
		}

		updated, _ := dao.GetByRestoreID("restore-001")
		if updated.EndTime.IsZero() {
			t.Error("Expected EndTime to be set")
		}
	})

	t.Run("Delete", func(t *testing.T) {
		err := dao.Delete(1)
		if err != nil {
			t.Errorf("Failed to delete task: %v", err)
		}

		_, err = dao.GetByID(1)
		if err == nil {
			t.Error("Expected error when getting deleted task")
		}
	})
}
