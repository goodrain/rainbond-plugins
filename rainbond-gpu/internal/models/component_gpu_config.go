package models

import (
	"time"
)

// ComponentGPUConfig represents GPU configuration for a component (Deployment/StatefulSet)
type ComponentGPUConfig struct {
	ID               uint      `gorm:"primaryKey" json:"id"`
	ServiceID        string    `gorm:"uniqueIndex;not null;size:100" json:"service_id"` // Component ID
	GPUCount         int       `gorm:"default:0" json:"gpu_count"`                       // Number of GPUs to request
	GPUMemory        int64     `gorm:"default:0" json:"gpu_memory"`                      // GPU memory in MiB (ignored in exclusive mode)
	GPUType          string    `gorm:"size:100" json:"gpu_type"`                         // GPU type preference (e.g., "nvidia.com/gpu")
	ExclusiveMode    bool      `gorm:"default:false" json:"exclusive_mode"`              // Exclusive mode: allocate whole GPU card(s) without memory limit
	Description      string    `gorm:"size:500" json:"description"`                      // Optional description
	CreatedBy        string    `gorm:"size:100" json:"created_by"`
	UpdatedBy        string    `gorm:"size:100" json:"updated_by"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// TableName specifies the table name for ComponentGPUConfig
func (ComponentGPUConfig) TableName() string {
	return "component_gpu_configs"
}

// ComponentGPUConfigCreateRequest represents the request to create a component GPU config
type ComponentGPUConfigCreateRequest struct {
	ServiceID     string `json:"service_id" binding:"required"`
	GPUCount      int    `json:"gpu_count" binding:"min=0"`
	GPUMemory     int64  `json:"gpu_memory" binding:"min=0"`
	GPUType       string `json:"gpu_type"`
	ExclusiveMode bool   `json:"exclusive_mode"`
	Description   string `json:"description"`
	CreatedBy     string `json:"created_by"`
}

// ComponentGPUConfigUpdateRequest represents the request to update a component GPU config
type ComponentGPUConfigUpdateRequest struct {
	GPUCount      *int    `json:"gpu_count" binding:"omitempty,min=0"`
	GPUMemory     *int64  `json:"gpu_memory" binding:"omitempty,min=0"`
	GPUType       *string `json:"gpu_type"`
	ExclusiveMode *bool   `json:"exclusive_mode"`
	Description   *string `json:"description"`
	UpdatedBy     string  `json:"updated_by"`
}
