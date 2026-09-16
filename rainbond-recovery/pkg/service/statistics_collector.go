package service

import (
	"fmt"

	"gorm.io/gorm"
)

// StatisticsCollector 统计数据收集器
// 使用轻量级COUNT查询收集备份统计信息,而不是全量读取数据
type StatisticsCollector struct {
	regionDB  *gorm.DB
	consoleDB *gorm.DB
}

// BackupStatistics 备份统计信息
type BackupStatistics struct {
	TenantCount      int `json:"tenant_count"`
	UserCount        int `json:"user_count"`
	AppCount         int `json:"app_count"`
	ComponentCount   int `json:"component_count"`
	PVCount          int `json:"pv_count"`
	PVCCount         int `json:"pvc_count"`
}

// NewStatisticsCollector 创建统计数据收集器
func NewStatisticsCollector(regionDB, consoleDB *gorm.DB) *StatisticsCollector {
	return &StatisticsCollector{
		regionDB:  regionDB,
		consoleDB: consoleDB,
	}
}

// CollectStatistics 收集统计数据(全量备份,不按 RegionID 过滤)
func (c *StatisticsCollector) CollectStatistics() (*BackupStatistics, error) {
	stats := &BackupStatistics{}

	// Region DB 统计（如果数据库不存在则跳过）
	if c.regionDB != nil {
		if err := c.collectRegionStatistics(stats); err != nil {
			return nil, fmt.Errorf("failed to collect region statistics: %w", err)
		}
	}

	// Console DB 统计（如果数据库不存在则跳过）
	if c.consoleDB != nil {
		if err := c.collectConsoleStatistics(stats); err != nil {
			return nil, fmt.Errorf("failed to collect console statistics: %w", err)
		}
	}

	return stats, nil
}

// collectRegionStatistics 收集 Region DB 统计数据
func (c *StatisticsCollector) collectRegionStatistics(stats *BackupStatistics) error {
	// 租户数量
	var tenantCount int64
	if err := c.regionDB.Table("tenants").Count(&tenantCount).Error; err != nil {
		return fmt.Errorf("failed to count tenants: %w", err)
	}
	stats.TenantCount = int(tenantCount)

	// 应用数量
	var appCount int64
	if err := c.regionDB.Table("applications").Count(&appCount).Error; err != nil {
		return fmt.Errorf("failed to count applications: %w", err)
	}
	stats.AppCount = int(appCount)

	// 组件数量
	var componentCount int64
	if err := c.regionDB.Table("tenant_services").Count(&componentCount).Error; err != nil {
		return fmt.Errorf("failed to count components: %w", err)
	}
	stats.ComponentCount = int(componentCount)

	return nil
}

// collectConsoleStatistics 收集 Console DB 统计数据
func (c *StatisticsCollector) collectConsoleStatistics(stats *BackupStatistics) error {
	// 用户数量
	var userCount int64
	if err := c.consoleDB.Table("user_info").Count(&userCount).Error; err != nil {
		return fmt.Errorf("failed to count users: %w", err)
	}
	stats.UserCount = int(userCount)

	return nil
}

// SetK8sStatistics 设置 K8s 资源统计数据
// PV 和 PVC 数量在 K8s 导出时获取
func (s *BackupStatistics) SetK8sStatistics(pvCount, pvcCount int) {
	s.PVCount = pvCount
	s.PVCCount = pvcCount
}
