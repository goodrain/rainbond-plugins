package service

import (
	"fmt"
	"sync"

	"github.com/rainbond/rainbond-gpu/internal/database"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"gorm.io/gorm"
)

type ComponentGPUService struct {
	db      *gorm.DB
	cache   *ComponentGPUConfigCache
	writeMu sync.Mutex
}

func NewComponentGPUService() *ComponentGPUService {
	return NewComponentGPUServiceWithDB(database.GetDB(), NewComponentGPUConfigCache())
}

// NewComponentGPUServiceWithDB creates a component GPU service with explicit
// dependencies. It is primarily useful for startup wiring and isolated tests.
func NewComponentGPUServiceWithDB(db *gorm.DB, cache *ComponentGPUConfigCache) *ComponentGPUService {
	if cache == nil {
		cache = NewComponentGPUConfigCache()
	}
	return &ComponentGPUService{db: db, cache: cache}
}

// LoadCache preloads every persisted component GPU config into memory.
func (s *ComponentGPUService) LoadCache() error {
	configs, err := s.ListConfigs()
	if err != nil {
		return fmt.Errorf("failed to load component GPU config cache: %w", err)
	}
	for _, config := range configs {
		if err := config.Validate(); err != nil {
			return fmt.Errorf("validate component GPU config %q: %w", config.ServiceID, err)
		}
	}
	s.cache.ReplaceAll(configs)
	return nil
}

// Cache returns the shared component GPU config cache.
func (s *ComponentGPUService) Cache() *ComponentGPUConfigCache {
	return s.cache
}

// CreateConfig creates a new GPU configuration for a component
func (s *ComponentGPUService) CreateConfig(req *models.ComponentGPUConfigCreateRequest) (*models.ComponentGPUConfig, error) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	config := &models.ComponentGPUConfig{
		ServiceID:     req.ServiceID,
		GPUCount:      req.GPUCount,
		GPUMemory:     req.GPUMemory,
		GPUType:       req.GPUType,
		ExclusiveMode: req.ExclusiveMode,
		Description:   req.Description,
		CreatedBy:     req.CreatedBy,
	}
	if err := config.Validate(); err != nil {
		return nil, err
	}

	if err := s.db.Create(config).Error; err != nil {
		return nil, fmt.Errorf("failed to create config: %w", err)
	}

	s.cache.Upsert(*config)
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
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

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

	var config models.ComponentGPUConfig
	if err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("service_id = ?", serviceID).First(&config).Error; err != nil {
			if err == gorm.ErrRecordNotFound {
				return fmt.Errorf("config not found for service_id %s", serviceID)
			}
			return err
		}

		if err := tx.Model(&config).Updates(updates).Error; err != nil {
			return err
		}

		// Reload inside the same transaction so the cache receives the exact
		// value committed by this update.
		if err := tx.Where("service_id = ?", serviceID).First(&config).Error; err != nil {
			return err
		}
		return config.Validate()
	}); err != nil {
		return nil, err
	}

	// Keep the write lock until the committed value is visible in the cache.
	s.cache.Upsert(config)
	return &config, nil
}

// DeleteConfig deletes a GPU configuration
func (s *ComponentGPUService) DeleteConfig(serviceID string) error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	result := s.db.Where("service_id = ?", serviceID).Delete(&models.ComponentGPUConfig{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return fmt.Errorf("config not found for service_id %s", serviceID)
	}
	s.cache.Delete(serviceID)
	return nil
}
