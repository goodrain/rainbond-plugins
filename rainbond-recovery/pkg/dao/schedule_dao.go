package dao

import (
	"github.com/goodrain/rainbond-recovery/pkg/models"
	"gorm.io/gorm"
)

// ScheduleDao 定时备份配置DAO接口
type ScheduleDao interface {
	Get() (*models.ScheduleConfig, error)
	CreateOrUpdate(config *models.ScheduleConfig) error
	Delete() error
}

// ScheduleDaoImpl 定时备份配置DAO实现
type ScheduleDaoImpl struct {
	DB *gorm.DB
}

// NewScheduleDao 创建ScheduleDao
func NewScheduleDao(db *gorm.DB) ScheduleDao {
	return &ScheduleDaoImpl{DB: db}
}

// Get 获取定时备份配置（只有一条记录）
func (d *ScheduleDaoImpl) Get() (*models.ScheduleConfig, error) {
	var config models.ScheduleConfig
	err := d.DB.First(&config).Error
	if err != nil {
		return nil, err
	}
	return &config, nil
}

// CreateOrUpdate 创建或更新定时备份配置
func (d *ScheduleDaoImpl) CreateOrUpdate(config *models.ScheduleConfig) error {
	// 先尝试获取现有配置
	existing, err := d.Get()
	if err != nil && err != gorm.ErrRecordNotFound {
		return err
	}

	if existing != nil {
		// 更新现有配置
		config.ID = existing.ID
		return d.DB.Model(config).Omit("created_at").Updates(config).Error
	}

	// 创建新配置
	return d.DB.Create(config).Error
}

// Delete 删除定时备份配置
func (d *ScheduleDaoImpl) Delete() error {
	return d.DB.Where("1=1").Delete(&models.ScheduleConfig{}).Error
}
