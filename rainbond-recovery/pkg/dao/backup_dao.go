package dao

import (
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"gorm.io/gorm"
)

// BackupDao 备份记录DAO接口
type BackupDao interface {
	Create(backup *models.Backup) error
	GetByID(id uint) (*models.Backup, error)
	GetByBackupID(backupID string) (*models.Backup, error)
	List(offset, limit int) ([]*models.Backup, error)
	ListBySourceType(sourceType string, offset, limit int) ([]*models.Backup, error)
	ListByStatus(status string, offset, limit int) ([]*models.Backup, error)
	ListWithFilters(filters map[string]interface{}, offset, limit int) ([]*models.Backup, error)
	UpdateStatus(backupID, status, errorMessage string) error
	Update(backup *models.Backup) error
	Delete(id uint) error
}

// BackupDaoImpl 备份记录DAO实现
type BackupDaoImpl struct {
	DB *gorm.DB
}

// NewBackupDao 创建BackupDao
func NewBackupDao(db *gorm.DB) BackupDao {
	return &BackupDaoImpl{DB: db}
}

// Create 创建备份记录
func (d *BackupDaoImpl) Create(backup *models.Backup) error {
	return d.DB.Create(backup).Error
}

// GetByID 根据ID获取备份记录
func (d *BackupDaoImpl) GetByID(id uint) (*models.Backup, error) {
	var backup models.Backup
	err := d.DB.Where("id = ?", id).First(&backup).Error
	if err != nil {
		return nil, err
	}
	return &backup, nil
}

// GetByBackupID 根据BackupID获取备份记录
func (d *BackupDaoImpl) GetByBackupID(backupID string) (*models.Backup, error) {
	var backup models.Backup
	err := d.DB.Where("backup_id = ?", backupID).First(&backup).Error
	if err != nil {
		return nil, err
	}
	return &backup, nil
}

// List 获取备份列表（分页）
func (d *BackupDaoImpl) List(offset, limit int) ([]*models.Backup, error) {
	var backups []*models.Backup
	err := d.DB.Order("created_at DESC").Offset(offset).Limit(limit).Find(&backups).Error
	return backups, err
}

// ListBySourceType 根据来源类型获取备份列表
func (d *BackupDaoImpl) ListBySourceType(sourceType string, offset, limit int) ([]*models.Backup, error) {
	var backups []*models.Backup
	err := d.DB.Where("source_type = ?", sourceType).
		Order("created_at DESC").
		Offset(offset).
		Limit(limit).
		Find(&backups).Error
	return backups, err
}

// ListByStatus 根据状态获取备份列表
func (d *BackupDaoImpl) ListByStatus(status string, offset, limit int) ([]*models.Backup, error) {
	var backups []*models.Backup
	err := d.DB.Where("status = ?", status).
		Order("created_at DESC").
		Offset(offset).
		Limit(limit).
		Find(&backups).Error
	return backups, err
}

// ListWithFilters 根据多个过滤条件获取备份列表
// filters 支持的字段: storage_id, backup_type, status
// 注意：此方法会自动排除 backup_type = "upload" 的记录
func (d *BackupDaoImpl) ListWithFilters(filters map[string]interface{}, offset, limit int) ([]*models.Backup, error) {
	var backups []*models.Backup
	query := d.DB.Model(&models.Backup{})

	// 自动排除 backup_type = "upload" 的记录
	query = query.Where("backup_type != ?", "upload")

	// 应用过滤条件
	for key, value := range filters {
		if value != nil && value != "" {
			query = query.Where(key+" = ?", value)
		}
	}

	err := query.Order("created_at DESC").
		Offset(offset).
		Limit(limit).
		Find(&backups).Error
	return backups, err
}

// UpdateStatus 更新备份状态
func (d *BackupDaoImpl) UpdateStatus(backupID, status, errorMessage string) error {
	updates := map[string]interface{}{
		"status": status,
	}
	if errorMessage != "" {
		updates["error_message"] = errorMessage
	}
	return d.DB.Model(&models.Backup{}).
		Where("backup_id = ?", backupID).
		Updates(updates).Error
}

// Update 更新备份记录
func (d *BackupDaoImpl) Update(backup *models.Backup) error {
	return d.DB.Save(backup).Error
}

// Delete 删除备份记录
func (d *BackupDaoImpl) Delete(id uint) error {
	return d.DB.Delete(&models.Backup{}, id).Error
}
