package dao

import (
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"gorm.io/gorm"
)

// RestoreTaskDao 恢复任务DAO接口
type RestoreTaskDao interface {
	Create(task *models.RestoreTask) error
	GetByID(id uint) (*models.RestoreTask, error)
	GetByIDWithBackup(id uint) (*models.RestoreTaskWithBackup, error)
	GetByRestoreID(restoreID string) (*models.RestoreTask, error)
	List(offset, limit int) ([]*models.RestoreTaskWithBackup, error)
	ListByBackupID(backupID string) ([]*models.RestoreTaskWithBackup, error)
	ListWithFilters(filters map[string]interface{}, offset, limit int) ([]*models.RestoreTaskWithBackup, error)
	UpdateStatus(restoreID, status, errorMessage string) error
	Update(task *models.RestoreTask) error
	Delete(id uint) error
}

// RestoreTaskDaoImpl 恢复任务DAO实现
type RestoreTaskDaoImpl struct {
	DB *gorm.DB
}

// NewRestoreTaskDao 创建RestoreTaskDao
func NewRestoreTaskDao(db *gorm.DB) RestoreTaskDao {
	return &RestoreTaskDaoImpl{DB: db}
}

// Create 创建恢复任务
func (d *RestoreTaskDaoImpl) Create(task *models.RestoreTask) error {
	return d.DB.Create(task).Error
}

// GetByID 根据ID获取恢复任务
func (d *RestoreTaskDaoImpl) GetByID(id uint) (*models.RestoreTask, error) {
	var task models.RestoreTask
	err := d.DB.Where("id = ?", id).First(&task).Error
	if err != nil {
		return nil, err
	}
	return &task, nil
}

// GetByIDWithBackup 根据ID获取恢复任务（JOIN备份表获取备份名称）
func (d *RestoreTaskDaoImpl) GetByIDWithBackup(id uint) (*models.RestoreTaskWithBackup, error) {
	var task models.RestoreTaskWithBackup
	err := d.DB.Table("restore_tasks").
		Select("restore_tasks.*, backups.backup_name").
		Joins("LEFT JOIN backups ON restore_tasks.backup_id = backups.backup_id").
		Where("restore_tasks.id = ?", id).
		First(&task).Error
	if err != nil {
		return nil, err
	}
	return &task, nil
}

// GetByRestoreID 根据RestoreID获取恢复任务
func (d *RestoreTaskDaoImpl) GetByRestoreID(restoreID string) (*models.RestoreTask, error) {
	var task models.RestoreTask
	err := d.DB.Where("restore_id = ?", restoreID).First(&task).Error
	if err != nil {
		return nil, err
	}
	return &task, nil
}

// List 获取恢复任务列表（分页，JOIN备份表获取备份名称）
func (d *RestoreTaskDaoImpl) List(offset, limit int) ([]*models.RestoreTaskWithBackup, error) {
	var tasks []*models.RestoreTaskWithBackup
	err := d.DB.Table("restore_tasks").
		Select("restore_tasks.*, backups.backup_name").
		Joins("LEFT JOIN backups ON restore_tasks.backup_id = backups.backup_id").
		Order("restore_tasks.created_at DESC").
		Offset(offset).
		Limit(limit).
		Find(&tasks).Error
	return tasks, err
}

// ListByBackupID 根据BackupID获取恢复任务列表（JOIN备份表获取备份名称）
func (d *RestoreTaskDaoImpl) ListByBackupID(backupID string) ([]*models.RestoreTaskWithBackup, error) {
	var tasks []*models.RestoreTaskWithBackup
	err := d.DB.Table("restore_tasks").
		Select("restore_tasks.*, backups.backup_name").
		Joins("LEFT JOIN backups ON restore_tasks.backup_id = backups.backup_id").
		Where("restore_tasks.backup_id = ?", backupID).
		Order("restore_tasks.created_at DESC").
		Find(&tasks).Error
	return tasks, err
}

// ListWithFilters 根据多个过滤条件获取恢复任务列表（JOIN备份表获取备份名称）
// filters 支持的字段: backup_id, status
func (d *RestoreTaskDaoImpl) ListWithFilters(filters map[string]interface{}, offset, limit int) ([]*models.RestoreTaskWithBackup, error) {
	var tasks []*models.RestoreTaskWithBackup
	query := d.DB.Table("restore_tasks").
		Select("restore_tasks.*, backups.backup_name").
		Joins("LEFT JOIN backups ON restore_tasks.backup_id = backups.backup_id")

	// 应用过滤条件（需要加上表前缀）
	for key, value := range filters {
		if value != nil && value != "" {
			query = query.Where("restore_tasks."+key+" = ?", value)
		}
	}

	err := query.Order("restore_tasks.created_at DESC").
		Offset(offset).
		Limit(limit).
		Find(&tasks).Error
	return tasks, err
}

// UpdateStatus 更新恢复任务状态
func (d *RestoreTaskDaoImpl) UpdateStatus(restoreID, status, errorMessage string) error {
	updates := map[string]interface{}{
		"status": status,
	}
	if errorMessage != "" {
		updates["error_message"] = errorMessage
	}
	return d.DB.Model(&models.RestoreTask{}).
		Where("restore_id = ?", restoreID).
		Updates(updates).Error
}

// Update 更新恢复任务
func (d *RestoreTaskDaoImpl) Update(task *models.RestoreTask) error {
	return d.DB.Save(task).Error
}

// Delete 删除恢复任务
func (d *RestoreTaskDaoImpl) Delete(id uint) error {
	return d.DB.Delete(&models.RestoreTask{}, id).Error
}
