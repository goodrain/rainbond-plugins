package dao

import (
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"gorm.io/gorm"
)

// S3StorageDao S3存储配置DAO接口
type S3StorageDao interface {
	Create(storage *models.S3Storage) error
	GetByID(id uint) (*models.S3Storage, error)
	GetByStorageID(storageID string) (*models.S3Storage, error)
	List() ([]*models.S3Storage, error)
	ListByType(storageType string) ([]*models.S3Storage, error)
	ListEnabled() ([]*models.S3Storage, error)
	Update(storage *models.S3Storage) error
	Delete(id uint) error
	ClearAllDefaults() error
}

// S3StorageDaoImpl S3存储配置DAO实现
type S3StorageDaoImpl struct {
	DB *gorm.DB
}

// NewS3StorageDao 创建S3StorageDao
func NewS3StorageDao(db *gorm.DB) S3StorageDao {
	return &S3StorageDaoImpl{DB: db}
}

// Create 创建S3存储配置
func (d *S3StorageDaoImpl) Create(storage *models.S3Storage) error {
	return d.DB.Create(storage).Error
}

// GetByID 根据ID获取S3存储配置
func (d *S3StorageDaoImpl) GetByID(id uint) (*models.S3Storage, error) {
	var storage models.S3Storage
	err := d.DB.Where("id = ?", id).First(&storage).Error
	if err != nil {
		return nil, err
	}
	return &storage, nil
}

// GetByStorageID 根据StorageID获取S3存储配置
func (d *S3StorageDaoImpl) GetByStorageID(storageID string) (*models.S3Storage, error) {
	var storage models.S3Storage
	err := d.DB.Where("storage_id = ?", storageID).First(&storage).Error
	if err != nil {
		return nil, err
	}
	return &storage, nil
}

// List 获取所有S3存储配置
func (d *S3StorageDaoImpl) List() ([]*models.S3Storage, error) {
	var storages []*models.S3Storage
	err := d.DB.Order("created_at DESC").Find(&storages).Error
	return storages, err
}

// ListByType 根据类型获取S3存储配置
// storageType: "" (all), "system" (system only), "user" (non-system only)
func (d *S3StorageDaoImpl) ListByType(storageType string) ([]*models.S3Storage, error) {
	var storages []*models.S3Storage
	query := d.DB.Order("created_at DESC")

	switch storageType {
	case "system":
		query = query.Where("is_system = ?", true)
	case "user":
		query = query.Where("is_system = ?", false)
	default:
		// 不传或传其他值，查询所有
	}

	err := query.Find(&storages).Error
	return storages, err
}

// ListEnabled 获取所有启用的S3存储配置
func (d *S3StorageDaoImpl) ListEnabled() ([]*models.S3Storage, error) {
	var storages []*models.S3Storage
	err := d.DB.Where("enabled = ?", true).Order("created_at DESC").Find(&storages).Error
	return storages, err
}

// Update 更新S3存储配置
func (d *S3StorageDaoImpl) Update(storage *models.S3Storage) error {
	return d.DB.Save(storage).Error
}

// Delete 删除S3存储配置
func (d *S3StorageDaoImpl) Delete(id uint) error {
	return d.DB.Delete(&models.S3Storage{}, id).Error
}

// ClearAllDefaults 清除所有存储的默认标记
func (d *S3StorageDaoImpl) ClearAllDefaults() error {
	return d.DB.Model(&models.S3Storage{}).Where("is_default = ?", true).Update("is_default", false).Error
}
