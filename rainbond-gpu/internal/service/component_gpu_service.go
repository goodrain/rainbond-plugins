package service

import (
	"fmt"

	"github.com/rainbond/rainbond-gpu/internal/database"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"gorm.io/gorm"
)

type ComponentGPUService struct {
	db *gorm.DB
}

func NewComponentGPUService() *ComponentGPUService {
	return &ComponentGPUService{
		db: database.GetDB(),
	}
}

// CreateConfig creates a new GPU configuration for a component
func (s *ComponentGPUService) CreateConfig(req *models.ComponentGPUConfigCreateRequest) (*models.ComponentGPUConfig, error) {
	config := &models.ComponentGPUConfig{
		ServiceID:     req.ServiceID,
		GPUCount:      req.GPUCount,
		GPUMemory:     req.GPUMemory,
		GPUType:       req.GPUType,
		ExclusiveMode: req.ExclusiveMode,
		Description:   req.Description,
		CreatedBy:     req.CreatedBy,
	}

	if err := s.db.Create(config).Error; err != nil {
		return nil, fmt.Errorf("failed to create config: %w", err)
	}

	return config, nil
}

// GetConfig gets GPU configuration by service ID
func (s *ComponentGPUService) GetConfig(serviceID string) (*models.ComponentGPUConfig, error) {
	var config models.ComponentGPUConfig
	if err := s.db.Where("service_id = ?", serviceID).First(&config).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, fmt.Errorf("config not found for service_id %s", serviceID)
		}
		return nil, err
	}
	return &config, nil
}

// ListConfigs lists all GPU configurations
func (s *ComponentGPUService) ListConfigs() ([]models.ComponentGPUConfig, error) {
	var configs []models.ComponentGPUConfig

	if err := s.db.Order("service_id").Find(&configs).Error; err != nil {
		return nil, err
	}

	return configs, nil
}

// UpdateConfig updates an existing GPU configuration
func (s *ComponentGPUService) UpdateConfig(serviceID string, req *models.ComponentGPUConfigUpdateRequest) (*models.ComponentGPUConfig, error) {
	var config models.ComponentGPUConfig
	if err := s.db.Where("service_id = ?", serviceID).First(&config).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, fmt.Errorf("config not found for service_id %s", serviceID)
		}
		return nil, err
	}

	updates := make(map[string]interface{})
	if req.GPUCount != nil {
		updates["gpu_count"] = *req.GPUCount
	}
	if req.GPUMemory != nil {
		updates["gpu_memory"] = *req.GPUMemory
	}
	if req.GPUType != nil {
		updates["gpu_type"] = *req.GPUType
	}
	if req.ExclusiveMode != nil {
		updates["exclusive_mode"] = *req.ExclusiveMode
	}
	if req.Description != nil {
		updates["description"] = *req.Description
	}
	if req.UpdatedBy != "" {
		updates["updated_by"] = req.UpdatedBy
	}

	if err := s.db.Model(&config).Updates(updates).Error; err != nil {
		return nil, err
	}

	// Reload to get updated values
	if err := s.db.Where("service_id = ?", serviceID).First(&config).Error; err != nil {
		return nil, err
	}

	return &config, nil
}

// DeleteConfig deletes a GPU configuration
func (s *ComponentGPUService) DeleteConfig(serviceID string) error {
	result := s.db.Where("service_id = ?", serviceID).Delete(&models.ComponentGPUConfig{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return fmt.Errorf("config not found for service_id %s", serviceID)
	}
	return nil
}
