package models

import (
	"testing"
	"time"
)

func timePtr(t time.Time) *time.Time {
	return &t
}

// TestS3StorageTableName 测试S3Storage表名
func TestS3StorageTableName(t *testing.T) {
	storage := &S3Storage{}
	expected := "s3_storages"
	if storage.TableName() != expected {
		t.Errorf("Expected table name %s, got %s", expected, storage.TableName())
	}
}

// TestBackupTableName 测试Backup表名
func TestBackupTableName(t *testing.T) {
	backup := &Backup{}
	expected := "backups"
	if backup.TableName() != expected {
		t.Errorf("Expected table name %s, got %s", expected, backup.TableName())
	}
}

// TestRestoreTaskTableName 测试RestoreTask表名
func TestRestoreTaskTableName(t *testing.T) {
	task := &RestoreTask{}
	expected := "restore_tasks"
	if task.TableName() != expected {
		t.Errorf("Expected table name %s, got %s", expected, task.TableName())
	}
}

// TestS3StorageModel 测试S3Storage模型字段
func TestS3StorageModel(t *testing.T) {
	storage := &S3Storage{
		Model: Model{
			ID:        1,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		},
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

	if storage.StorageID != "storage-001" {
		t.Errorf("Expected StorageID storage-001, got %s", storage.StorageID)
	}
	if storage.StorageName != "Test Storage" {
		t.Errorf("Expected StorageName 'Test Storage', got %s", storage.StorageName)
	}
	if !storage.Enabled {
		t.Error("Expected Enabled to be true")
	}
}

// TestBackupModel 测试Backup模型字段
func TestBackupModel(t *testing.T) {
	backup := &Backup{
		Model: Model{
			ID:        1,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		},
		BackupID:       "backup-001",
		BackupName:     "Test Backup",
		BackupType:     "manual",
		SourceType:     "s3",
		Status:         "completed",
		StorageID:      "storage-001",
		S3Path:         "backups/2026/01/backup-001/backup.tar.gz",
		BackupSize:     1024000,
		TenantCount:    5,
		AppCount:       10,
		ComponentCount: 20,
		PVCount:        15,
		PVCCount:       18,
		EventID:        "event-001",
		StartTime:      timePtr(time.Now()),
		EndTime:        timePtr(time.Now()),
	}

	if backup.BackupID != "backup-001" {
		t.Errorf("Expected BackupID backup-001, got %s", backup.BackupID)
	}
	if backup.BackupType != "manual" {
		t.Errorf("Expected BackupType manual, got %s", backup.BackupType)
	}
	if backup.SourceType != "s3" {
		t.Errorf("Expected SourceType s3, got %s", backup.SourceType)
	}
	if backup.TenantCount != 5 {
		t.Errorf("Expected TenantCount 5, got %d", backup.TenantCount)
	}
}

// TestBackupModelUploadType 测试upload类型的Backup
func TestBackupModelUploadType(t *testing.T) {
	backup := &Backup{
		Model: Model{
			ID:        2,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		},
		BackupID:   "backup-002",
		BackupName: "Uploaded Backup",
		BackupType: "upload",
		SourceType: "upload",
		Status:     "success",
		LocalPath:  "/data/backups/uploaded/backup-002/backup.tar.gz",
		BackupSize: 2048000,
	}

	if backup.SourceType != "upload" {
		t.Errorf("Expected SourceType upload, got %s", backup.SourceType)
	}
	if backup.LocalPath == "" {
		t.Error("Expected LocalPath to be set for upload type")
	}
	if backup.StorageID != "" {
		t.Error("Expected StorageID to be empty for upload type")
	}
}

// TestRestoreTaskModel 测试RestoreTask模型字段
func TestRestoreTaskModel(t *testing.T) {
	task := &RestoreTask{
		Model: Model{
			ID:        1,
			CreatedAt: time.Now(),
			UpdatedAt: time.Now(),
		},
		RestoreID:         "restore-001",
		BackupID:          "backup-001",
		Status:            "running",
		TargetRegionID:    "test-cluster",
		EventID:           "event-002",
		StartTime:         timePtr(time.Now()),
	}

	if task.RestoreID != "restore-001" {
		t.Errorf("Expected RestoreID restore-001, got %s", task.RestoreID)
	}
	if task.BackupID != "backup-001" {
		t.Errorf("Expected BackupID backup-001, got %s", task.BackupID)
	}
	if task.Status != "running" {
		t.Errorf("Expected Status running, got %s", task.Status)
	}
}
