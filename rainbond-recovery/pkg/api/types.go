package api

import "time"

// Response 通用响应结构
type Response struct {
	Code    int         `json:"code"`
	Message string      `json:"message"`
	Data    interface{} `json:"data,omitempty"`
}

// CreateS3StorageRequest 创建S3存储配置请求
type CreateS3StorageRequest struct {
	StorageName string `json:"storage_name" binding:"required"`
	Endpoint    string `json:"endpoint" binding:"required"`
	Bucket      string `json:"bucket" binding:"required"`
	AccessKey   string `json:"access_key" binding:"required"`
	SecretKey   string `json:"secret_key" binding:"required"`
	Region      string `json:"region"`
	IsDefault   bool   `json:"is_default"`
}

// UpdateS3StorageRequest 更新S3存储配置请求
type UpdateS3StorageRequest struct {
	StorageName string `json:"storage_name"`
	Endpoint    string `json:"endpoint"`
	Bucket      string `json:"bucket"`
	AccessKey   string `json:"access_key"`
	SecretKey   string `json:"secret_key"`
	Region      string `json:"region"`
	IsDefault   *bool  `json:"is_default"`
	Enabled     *bool  `json:"enabled"`
}

// S3StorageResponse S3存储配置响应
type S3StorageResponse struct {
	ID          uint      `json:"id"`
	StorageID   string    `json:"storage_id"`
	StorageName string    `json:"storage_name"`
	Endpoint    string    `json:"endpoint"`
	Bucket      string    `json:"bucket"`
	AccessKey   string    `json:"access_key"`
	SecretKey   string    `json:"secret_key"` // 返回时掩码处理
	Region      string    `json:"region"`
	IsDefault   bool      `json:"is_default"`
	IsSystem    bool      `json:"is_system"` // 系统存储标识
	Enabled     bool      `json:"enabled"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

// TestConnectionRequest 测试连接请求
type TestConnectionRequest struct {
	StorageID string `json:"storage_id"`
}

// TestConnectionResponse 测试连接响应
type TestConnectionResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
}

// CreateBackupRequest 创建备份请求
type CreateBackupRequest struct {
	BackupName string `json:"backup_name" binding:"required"`
	StorageID  string `json:"storage_id" binding:"required"`
	RegionID   string `json:"region_id" binding:"required"` // 集群ID（Region UUID）
	// 注意：backup_type 不需要用户传递，通过此接口创建的都是手动备份（manual）
	// 定时备份（scheduled）由定时任务自动创建
}

// BackupResponse 备份响应
type BackupResponse struct {
	ID               uint       `json:"id"`
	BackupID         string     `json:"backup_id"`
	BackupName       string     `json:"backup_name"`
	BackupType       string     `json:"backup_type"`
	SourceType       string     `json:"source_type"`
	Status           string     `json:"status"`
	StorageID        string     `json:"storage_id"`
	RegionID         string     `json:"region_id,omitempty"` // 集群ID
	S3Path           string     `json:"s3_path,omitempty"`
	LocalPath        string     `json:"local_path,omitempty"`
	BackupSize       int64      `json:"backup_size"`
	TenantCount      int        `json:"tenant_count"`
	UserCount        int        `json:"user_count"`
	AppCount         int        `json:"app_count"`
	ComponentCount   int        `json:"component_count"`
	PVCount          int        `json:"pv_count"`
	PVCCount         int        `json:"pvc_count"`
	EventID          string     `json:"event_id,omitempty"`
	ErrorMessage     string     `json:"error_message,omitempty"`
	StartTime        *time.Time `json:"start_time,omitempty"`
	EndTime          *time.Time `json:"end_time,omitempty"`
	CreatedAt        time.Time  `json:"created_at"`
	UpdatedAt        time.Time  `json:"updated_at"`
}

// CreateRestoreRequest 创建恢复任务请求
type CreateRestoreRequest struct {
	BackupID       string `json:"backup_id" binding:"required"`
	TargetRegionID string `json:"target_region_id" binding:"required"` // 目标集群ID（Region UUID）
}

// RestoreTaskResponse 恢复任务响应
type RestoreTaskResponse struct {
	ID             uint       `json:"id"`
	RestoreID      string     `json:"restore_id"`
	BackupID       string     `json:"backup_id"`
	BackupName     string     `json:"backup_name,omitempty"`      // 备份名称（从备份表关联查询）
	Status         string     `json:"status"`
	TargetRegionID string     `json:"target_region_id,omitempty"` // 目标集群ID
	EventID        string     `json:"event_id,omitempty"`
	ErrorMessage   string     `json:"error_message,omitempty"`
	StartTime      *time.Time `json:"start_time,omitempty"`
	EndTime        *time.Time `json:"end_time,omitempty"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
}

// CreateScheduleRequest 创建定时备份请求
type CreateScheduleRequest struct {
	StorageID string `json:"storage_id" binding:"required"` // 存储ID
	CronExpr  string `json:"cron_expr" binding:"required"`  // cron表达式，如 "0 2 * * *"
}

// UpdateScheduleRequest 更新定时备份配置请求
type UpdateScheduleRequest struct {
	StorageID string `json:"storage_id" binding:"required"`
	CronExpr  string `json:"cron_expr" binding:"required"` // cron表达式，如 "0 2 * * *"
	Enabled   *bool  `json:"enabled"`                      // 是否启用
}

// ScheduleConfigResponse 定时备份配置响应
type ScheduleConfigResponse struct {
	ID        uint      `json:"id"`
	StorageID string    `json:"storage_id"`
	CronExpr  string    `json:"cron_expr"`
	Enabled   bool      `json:"enabled"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}
