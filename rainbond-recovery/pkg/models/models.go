package models

import (
	"time"
)

// Model base model with ID and CreatedAt
type Model struct {
	ID        uint      `gorm:"column:ID;primary_key" json:"id"`
	CreatedAt time.Time `gorm:"column:created_at" json:"created_at"`
	UpdatedAt time.Time `gorm:"column:updated_at" json:"updated_at"`
}

// Interface model interface
type Interface interface {
	TableName() string
}

// S3Storage S3存储配置
type S3Storage struct {
	Model
	StorageID   string `gorm:"column:storage_id;size:32;uniqueIndex" json:"storage_id"`
	StorageName string `gorm:"column:storage_name;size:128;not null" json:"storage_name"`
	Endpoint    string `gorm:"column:endpoint;size:256;not null" json:"endpoint"`
	Bucket      string `gorm:"column:bucket;size:128;not null" json:"bucket"`
	AccessKey   string `gorm:"column:access_key;size:256;not null" json:"access_key"`
	SecretKey   string `gorm:"column:secret_key;size:512;not null" json:"secret_key"` // AES加密存储
	Region      string `gorm:"column:region;size:64" json:"region"`
	IsDefault   bool   `gorm:"column:is_default;default:false" json:"is_default"`
	IsSystem    bool   `gorm:"column:is_system;default:false;index" json:"is_system"` // 系统存储标识,系统存储不允许删除
	Enabled     bool   `gorm:"column:enabled;default:true;index" json:"enabled"`
}

// TableName table name
func (S3Storage) TableName() string {
	return "s3_storages"
}

// Backup 备份记录
type Backup struct {
	Model
	BackupID       string    `gorm:"column:backup_id;size:32;uniqueIndex;not null" json:"backup_id"`
	BackupName     string    `gorm:"column:backup_name;size:128;not null" json:"backup_name"`
	BackupType     string    `gorm:"column:backup_type;size:32;not null" json:"backup_type"` // manual/scheduled/upload
	SourceType     string    `gorm:"column:source_type;size:32;default:'s3'" json:"source_type"` // s3/upload
	Status         string    `gorm:"column:status;size:32;not null;index" json:"status"` // pending/running/completed/failed/cancelled
	StorageID      string    `gorm:"column:storage_id;size:32" json:"storage_id"` // upload类型为空
	RegionID       string    `gorm:"column:region_id;size:64;index" json:"region_id"` // 集群ID（Region UUID）
	S3Path         string    `gorm:"column:s3_path;size:512" json:"s3_path"`
	LocalPath      string    `gorm:"column:local_path;size:512" json:"local_path"` // upload类型使用
	BackupSize     int64     `gorm:"column:backup_size;default:0" json:"backup_size"`

	// 统计信息
	TenantCount    int       `gorm:"column:tenant_count;default:0" json:"tenant_count"`           // 租户数量
	UserCount      int       `gorm:"column:user_count;default:0" json:"user_count"`               // 用户数量
	AppCount       int       `gorm:"column:app_count;default:0" json:"app_count"`                 // 应用数量
	ComponentCount int       `gorm:"column:component_count;default:0" json:"component_count"`     // 组件数量
	PVCount        int       `gorm:"column:pv_count;default:0" json:"pv_count"`                   // PV数量
	PVCCount       int       `gorm:"column:pvc_count;default:0" json:"pvc_count"`                 // PVC数量

	EventID        string     `gorm:"column:event_id;size:32;index" json:"event_id"`
	ErrorMessage   string     `gorm:"column:error_message;type:text" json:"error_message"`
	Metadata       string     `gorm:"column:metadata;type:longtext" json:"metadata"`
	Checksum       string     `gorm:"column:checksum;size:128" json:"checksum"` // 备份文件SHA256校验和
	StartTime      *time.Time `gorm:"column:start_time" json:"start_time,omitempty"`
	EndTime        *time.Time `gorm:"column:end_time" json:"end_time,omitempty"`
}

// TableName table name
func (Backup) TableName() string {
	return "backups"
}

// RestoreTask 恢复任务
type RestoreTask struct {
	Model
	RestoreID      string     `gorm:"column:restore_id;size:32;uniqueIndex;not null" json:"restore_id"`
	BackupID       string     `gorm:"column:backup_id;size:32;not null;index" json:"backup_id"`
	Status         string     `gorm:"column:status;size:32;not null;index" json:"status"` // pending/running/completed/failed/cancelled
	TargetRegionID string     `gorm:"column:target_region_id;size:64;index" json:"target_region_id"` // 目标集群ID
	EventID        string     `gorm:"column:event_id;size:32;index" json:"event_id"`
	ErrorMessage   string     `gorm:"column:error_message;type:text" json:"error_message"`
	StartTime      *time.Time `gorm:"column:start_time" json:"start_time,omitempty"`
	EndTime        *time.Time `gorm:"column:end_time" json:"end_time,omitempty"`
}

// TableName table name
func (RestoreTask) TableName() string {
	return "restore_tasks"
}

// ScheduleConfig 定时备份配置
type ScheduleConfig struct {
	Model
	StorageID string `gorm:"column:storage_id;size:32;not null" json:"storage_id"`
	CronExpr  string `gorm:"column:cron_expr;size:64;not null" json:"cron_expr"` // cron表达式
	Enabled   bool   `gorm:"column:enabled;default:true" json:"enabled"`
}

// TableName table name
func (ScheduleConfig) TableName() string {
	return "schedule_configs"
}

// RestoreTaskWithBackup 恢复任务连表查询结果（包含备份名称）
type RestoreTaskWithBackup struct {
	RestoreTask
	BackupName string `gorm:"column:backup_name" json:"backup_name"` // 从 backups 表关联的备份名称
}

// EventLog 事件日志
type EventLog struct {
	ID        uint      `gorm:"column:ID;primary_key" json:"id"`
	EventID   string    `gorm:"column:event_id;size:64;not null;index" json:"event_id"`
	Step      string    `gorm:"column:step;size:64" json:"step"`
	Level     string    `gorm:"column:level;size:16;index" json:"level"` // info/error/debug/warning
	Message   string    `gorm:"column:message;type:text" json:"message"`
	Metadata  string    `gorm:"column:metadata;type:json" json:"metadata"` // JSON格式的元数据
	Timestamp time.Time `gorm:"column:timestamp;index" json:"timestamp"`
}

// TableName table name
func (EventLog) TableName() string {
	return "event_logs"
}
