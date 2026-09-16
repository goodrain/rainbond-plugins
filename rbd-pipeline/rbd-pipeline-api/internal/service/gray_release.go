package service

import (
	"errors"
	"fmt"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
)

// GrayReleaseService 灰度发布服务接口
type GrayReleaseService interface {
	// CreateGrayRelease 创建灰度发布记录
	CreateGrayRelease(req *model.GrayReleaseCreateRequest) (*model.GrayRelease, error)

	// GetGrayReleaseByID 根据 ID 获取灰度发布记录
	GetGrayReleaseByID(id uint) (*model.GrayRelease, error)

	// GetActiveGrayReleaseByAppAndDomain 根据应用 ID 和域名获取活跃的灰度发布记���
	GetActiveGrayReleaseByAppAndDomain(appID uint, domainName string) (*model.GrayRelease, error)

	// GetActiveGrayReleasesByAppID 获取应用的所有活跃灰度发布记录
	GetActiveGrayReleasesByAppID(appID uint) ([]model.GrayRelease, error)

	// QueryGrayReleases 查询灰度发布记录列表
	QueryGrayReleases(query *model.GrayReleaseQueryRequest) (*model.GrayReleaseListResponse, error)

	// UpdateGrayRelease 更新灰度发布记录
	UpdateGrayRelease(id uint, req *model.GrayReleaseUpdateRequest) error

	// UpdateGrayRatio 更新灰度比例
	UpdateGrayRatio(id uint, grayRatio int, originalWeight, grayWeight *int) error

	// CompleteGrayRelease 标记灰度发布为已完成
	CompleteGrayRelease(id uint) error

	// RollbackGrayRelease 回滚灰度发布
	RollbackGrayRelease(id uint) error

	// FailGrayRelease 标记灰度发布为失败
	FailGrayRelease(id uint, errorMessage string) error

	// DeleteGrayRelease 删除灰度发布记录
	DeleteGrayRelease(id uint) error
}

// grayReleaseService 灰度发布服务实现
type grayReleaseService struct {
	grayReleaseRepo repository.GrayReleaseRepository
}

// NewGrayReleaseService 创建灰度发布服务
func NewGrayReleaseService(grayReleaseRepo repository.GrayReleaseRepository) GrayReleaseService {
	return &grayReleaseService{
		grayReleaseRepo: grayReleaseRepo,
	}
}

// CreateGrayRelease 创建灰度发布记录
func (s *grayReleaseService) CreateGrayRelease(req *model.GrayReleaseCreateRequest) (*model.GrayRelease, error) {
	// 验证灰度比例
	if req.GrayRatio >= 100 {
		return nil, errors.New("gray ratio must be less than 100 for creating a gray release record")
	}

	// 检查是否已存在活跃的灰度发布
	existing, err := s.grayReleaseRepo.GetByAppIDAndDomain(req.AppID, req.DomainName)
	if err == nil && existing != nil {
		return nil, fmt.Errorf("active gray release already exists for app_id %d and domain %s", req.AppID, req.DomainName)
	}

	// 创建灰度发布记录
	grayRelease := &model.GrayRelease{
		WorkflowExecutionID:  req.WorkflowExecutionID,
		WorkflowName:         req.WorkflowName,
		TaskName:             req.TaskName,
		AppID:                req.AppID,
		AppName:              req.AppName,
		TeamID:               req.TeamID,
		TeamName:             req.TeamName,
		RegionName:           req.RegionName,
		TemplateID:           req.TemplateID,
		TemplateVersion:      req.TemplateVersion,
		GrayAppID:            req.GrayAppID,
		GrayAppName:          req.GrayAppName,
		DomainName:           req.DomainName,
		GrayRatio:            req.GrayRatio,
		OriginalAppWeight:    req.OriginalAppWeight,
		GrayAppWeight:        req.GrayAppWeight,
		Status:               "active",
		MarketName:           req.MarketName,
		InstallFromCloud:     req.InstallFromCloud,
	}

	if err := s.grayReleaseRepo.Create(grayRelease); err != nil {
		return nil, fmt.Errorf("failed to create gray release record: %w", err)
	}

	return grayRelease, nil
}

// GetGrayReleaseByID 根据 ID 获取灰度发布记录
func (s *grayReleaseService) GetGrayReleaseByID(id uint) (*model.GrayRelease, error) {
	return s.grayReleaseRepo.GetByID(id)
}

// GetActiveGrayReleaseByAppAndDomain 根据应用 ID 和域名获取活跃的灰度发布记录
func (s *grayReleaseService) GetActiveGrayReleaseByAppAndDomain(appID uint, domainName string) (*model.GrayRelease, error) {
	return s.grayReleaseRepo.GetByAppIDAndDomain(appID, domainName)
}

// GetActiveGrayReleasesByAppID 获取应用的所有活跃灰度发布记录
func (s *grayReleaseService) GetActiveGrayReleasesByAppID(appID uint) ([]model.GrayRelease, error) {
	return s.grayReleaseRepo.GetActiveByAppID(appID)
}

// QueryGrayReleases 查询灰度发布记录列表
func (s *grayReleaseService) QueryGrayReleases(query *model.GrayReleaseQueryRequest) (*model.GrayReleaseListResponse, error) {
	// 设置默认分页参数
	if query.Page <= 0 {
		query.Page = 1
	}
	if query.PageSize <= 0 {
		query.PageSize = 20
	}
	if query.PageSize > 100 {
		query.PageSize = 100
	}

	grayReleases, total, err := s.grayReleaseRepo.Query(query)
	if err != nil {
		return nil, fmt.Errorf("failed to query gray releases: %w", err)
	}

	return &model.GrayReleaseListResponse{
		Total:        total,
		Page:         query.Page,
		PageSize:     query.PageSize,
		GrayReleases: grayReleases,
	}, nil
}

// UpdateGrayRelease 更新灰度发布记录
func (s *grayReleaseService) UpdateGrayRelease(id uint, req *model.GrayReleaseUpdateRequest) error {
	updates := make(map[string]interface{})

	if req.GrayRatio != nil {
		if *req.GrayRatio > 100 || *req.GrayRatio < 0 {
			return errors.New("gray ratio must be between 0 and 100")
		}
		updates["gray_ratio"] = *req.GrayRatio
	}

	if req.Status != nil {
		validStatuses := map[string]bool{
			"active":      true,
			"completed":   true,
			"rolled_back": true,
			"failed":      true,
		}
		if !validStatuses[*req.Status] {
			return errors.New("invalid status")
		}
		updates["status"] = *req.Status
	}

	if req.ErrorMessage != nil {
		updates["error_message"] = *req.ErrorMessage
	}

	if req.CompletedAt != nil {
		updates["completed_at"] = *req.CompletedAt
	}

	if len(updates) == 0 {
		return errors.New("no fields to update")
	}

	return s.grayReleaseRepo.UpdateByID(id, updates)
}

// UpdateGrayRatio 更新灰度比例
func (s *grayReleaseService) UpdateGrayRatio(id uint, grayRatio int, originalWeight, grayWeight *int) error {
	if grayRatio < 0 || grayRatio > 100 {
		return errors.New("gray ratio must be between 0 and 100")
	}

	// 获取当前记录
	_, err := s.grayReleaseRepo.GetByID(id)
	if err != nil {
		return fmt.Errorf("gray release not found: %w", err)
	}

	// 如果更新到 100%，标记为已完成
	if grayRatio == 100 {
		return s.grayReleaseRepo.MarkAsCompleted(id)
	}

	// 更新灰度比例
	return s.grayReleaseRepo.UpdateGrayRatio(id, grayRatio, originalWeight, grayWeight)
}

// CompleteGrayRelease 标记灰度发布为已完成
func (s *grayReleaseService) CompleteGrayRelease(id uint) error {
	return s.grayReleaseRepo.MarkAsCompleted(id)
}

// RollbackGrayRelease 回滚灰度发布
func (s *grayReleaseService) RollbackGrayRelease(id uint) error {
	// 获取当前记录
	grayRelease, err := s.grayReleaseRepo.GetByID(id)
	if err != nil {
		return fmt.Errorf("gray release not found: %w", err)
	}

	// 检查状态
	if grayRelease.Status != "active" {
		return fmt.Errorf("can only rollback active gray release, current status: %s", grayRelease.Status)
	}

	// 标记为已回滚
	return s.grayReleaseRepo.MarkAsRolledBack(id)
}

// FailGrayRelease 标记灰度发布为失败
func (s *grayReleaseService) FailGrayRelease(id uint, errorMessage string) error {
	return s.grayReleaseRepo.MarkAsFailed(id, errorMessage)
}

// DeleteGrayRelease 删除灰度发布记录
func (s *grayReleaseService) DeleteGrayRelease(id uint) error {
	return s.grayReleaseRepo.DeleteByID(id)
}
