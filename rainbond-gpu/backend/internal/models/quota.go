package models

import (
	"database/sql/driver"
	"encoding/json"
	"time"
)

// GPUTypeQuotaLimit represents quota limit for a specific GPU type
type GPUTypeQuotaLimit struct {
	MemoryLimit     int64 `json:"memory_limit"`               // Maximum GPU memory in MiB (0 = unlimited)
	MemoryAllocated int64 `json:"memory_allocated,omitempty"` // Current allocated GPU memory in MiB
}

// GPUTypeQuotas is a map of GPU resource name to quota limits
// Key: GPU resource name (e.g., "nvidia.com/gpu", "huawei.com/npu")
// Value: Quota limits for that GPU type
type GPUTypeQuotas map[string]GPUTypeQuotaLimit

// Scan implements sql.Scanner interface for GORM
func (g *GPUTypeQuotas) Scan(value interface{}) error {
	if value == nil {
		*g = make(GPUTypeQuotas)
		return nil
	}
	bytes, ok := value.([]byte)
	if !ok {
		return nil
	}
	return json.Unmarshal(bytes, g)
}

// Value implements driver.Valuer interface for GORM
func (g GPUTypeQuotas) Value() (driver.Value, error) {
	if len(g) == 0 {
		return "{}", nil
	}
	persisted := make(map[string]struct {
		MemoryLimit int64 `json:"memory_limit"`
	}, len(g))
	for resourceName, limit := range g {
		persisted[resourceName] = struct {
			MemoryLimit int64 `json:"memory_limit"`
		}{MemoryLimit: limit.MemoryLimit}
	}
	return json.Marshal(persisted)
}

// NamespaceGPUQuota represents GPU quota configuration for a namespace
type NamespaceGPUQuota struct {
	ID        uint   `gorm:"primaryKey" json:"id"`
	Namespace string `gorm:"uniqueIndex;not null;size:253" json:"namespace"` // K8s namespace name

	// Quota limits for different GPU types
	Quotas GPUTypeQuotas `gorm:"type:text" json:"quotas"`

	// Metadata
	Enabled     bool   `gorm:"default:true" json:"enabled"` // Whether quota is enabled
	Description string `gorm:"size:500" json:"description"` // Optional description
	CreatedBy   string `gorm:"size:100" json:"created_by"`  // User who created this quota
	UpdatedBy   string `gorm:"size:100" json:"updated_by"`  // User who last updated

	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// TableName specifies the table name for NamespaceGPUQuota
func (NamespaceGPUQuota) TableName() string {
	return "namespace_gpu_quotas"
}

// GPUTypeUsage represents usage for a specific GPU type
type GPUTypeUsage struct {
	ResourceName      string  `json:"resource_name"`      // GPU resource name
	MemoryUsed        int64   `json:"memory_used"`        // Currently used memory in MiB
	MemoryLimit       int64   `json:"memory_limit"`       // Memory quota limit
	MemoryUtilization float64 `json:"memory_utilization"` // Memory usage percentage
	IsOverQuota       bool    `json:"is_over_quota"`      // Whether usage exceeds quota
}

// QuotaUsage represents current GPU usage for a namespace
type QuotaUsage struct {
	Namespace    string         `json:"namespace"`
	GPUTypeUsage []GPUTypeUsage `json:"gpu_type_usage"` // Usage per GPU type
	Enabled      bool           `json:"enabled"`        // Whether quota is enabled
}

// QuotaCreateRequest represents the request to create a GPU quota
type QuotaCreateRequest struct {
	Namespace   string        `json:"namespace" binding:"required"`
	Quotas      GPUTypeQuotas `json:"quotas" binding:"required"` // Quota limits for each GPU type
	Description string        `json:"description"`
	CreatedBy   string        `json:"created_by"`
}

// QuotaUpdateRequest represents the request to update a GPU quota
type QuotaUpdateRequest struct {
	Quotas      *GPUTypeQuotas `json:"quotas"`
	Enabled     *bool          `json:"enabled"`
	Description *string        `json:"description"`
	UpdatedBy   string         `json:"updated_by"`
}

// AvailableGPUType represents a GPU type available in the cluster
type AvailableGPUType struct {
	ResourceName  string `json:"resource_name"`  // e.g., "nvidia.com/gpu"
	VendorName    string `json:"vendor_name"`    // e.g., "NVIDIA"
	TotalCapacity int64  `json:"total_capacity"` // Total available in cluster
	Description   string `json:"description"`    // Human-readable description
}
