package model

import (
	"time"
)

// GrayRelease 灰度发布记录
type GrayRelease struct {
	ID                   uint        `gorm:"primaryKey" json:"id"`
	WorkflowExecutionID  *uint       `gorm:"index" json:"workflowExecutionId,omitempty"`
	WorkflowName         string      `gorm:"size:255;not null;index" json:"workflowName"`
	TaskName             string      `gorm:"size:255;not null" json:"taskName"`

	// Application information
	AppID                uint        `gorm:"not null;index" json:"appId"`
	AppName              string      `gorm:"size:255" json:"appName,omitempty"`

	// Team and region
	TeamID               string      `gorm:"size:255;not null;index" json:"teamId"`
	TeamName             string      `gorm:"size:255" json:"teamName,omitempty"`
	RegionName           string      `gorm:"size:255;not null;index" json:"regionName"`

	// Template information
	TemplateID           string      `gorm:"size:255;not null" json:"templateId"`
	TemplateVersion      string      `gorm:"size:100" json:"templateVersion,omitempty"`

	// Gray release specific information
	GrayAppID            *uint       `gorm:"index" json:"grayAppId,omitempty"`
	GrayAppName          string      `gorm:"size:255" json:"grayAppName,omitempty"`
	DomainName           string      `gorm:"size:255;not null;index" json:"domainName"`
	GrayRatio            int         `gorm:"not null" json:"grayRatio"`
	OriginalAppWeight    *int        `json:"originalAppWeight,omitempty"`
	GrayAppWeight        *int        `json:"grayAppWeight,omitempty"`

	// Status tracking
	Status               string      `gorm:"size:50;not null;default:'active';index" json:"status"` // active, completed, rolled_back, failed
	LastGrayRatio        *int        `json:"lastGrayRatio,omitempty"`

	// Additional information
	MarketName           string      `gorm:"size:255" json:"marketName,omitempty"`
	InstallFromCloud     bool        `gorm:"default:false" json:"installFromCloud"`

	// Error handling
	ErrorMessage         string      `gorm:"type:text" json:"errorMessage,omitempty"`

	// Time information
	CreatedAt            time.Time   `json:"createdAt"`
	UpdatedAt            time.Time   `json:"updatedAt"`
	CompletedAt          *time.Time  `json:"completedAt,omitempty"`

	// Relations
	WorkflowExecution    *WorkflowExecution `gorm:"foreignKey:WorkflowExecutionID" json:"-"`
}

// TableName specifies table name
func (GrayRelease) TableName() string {
	return "gray_releases"
}

// GrayReleaseCreateRequest 创建灰度发布记录请求
type GrayReleaseCreateRequest struct {
	WorkflowExecutionID  *uint  `json:"workflowExecutionId,omitempty"`
	WorkflowName         string `json:"workflowName" binding:"required"`
	TaskName             string `json:"taskName" binding:"required"`

	AppID                uint   `json:"appId" binding:"required"`
	AppName              string `json:"appName,omitempty"`

	TeamID               string `json:"teamId" binding:"required"`
	TeamName             string `json:"teamName,omitempty"`
	RegionName           string `json:"regionName" binding:"required"`

	TemplateID           string `json:"templateId" binding:"required"`
	TemplateVersion      string `json:"templateVersion,omitempty"`

	GrayAppID            *uint  `json:"grayAppId,omitempty"`
	GrayAppName          string `json:"grayAppName,omitempty"`
	DomainName           string `json:"domainName" binding:"required"`
	GrayRatio            int    `json:"grayRatio" binding:"required,min=0,max=100"`
	OriginalAppWeight    *int   `json:"originalAppWeight,omitempty"`
	GrayAppWeight        *int   `json:"grayAppWeight,omitempty"`

	MarketName           string `json:"marketName,omitempty"`
	InstallFromCloud     bool   `json:"installFromCloud"`
}

// GrayReleaseUpdateRequest 更新灰度发布记录请求
type GrayReleaseUpdateRequest struct {
	GrayRatio            *int    `json:"grayRatio,omitempty"`
	Status               *string `json:"status,omitempty"`
	ErrorMessage         *string `json:"errorMessage,omitempty"`
	CompletedAt          *time.Time `json:"completedAt,omitempty"`
}

// GrayReleaseQueryRequest 查询灰度发布记录请求
type GrayReleaseQueryRequest struct {
	AppID                *uint   `form:"appId" json:"appId,omitempty"`
	GrayAppID            *uint   `form:"grayAppId" json:"grayAppId,omitempty"`
	TeamID               *string `form:"teamId" json:"teamId,omitempty"`
	RegionName           *string `form:"regionName" json:"regionName,omitempty"`
	Status               *string `form:"status" json:"status,omitempty"`
	DomainName           *string `form:"domainName" json:"domainName,omitempty"`
	WorkflowName         *string `form:"workflowName" json:"workflowName,omitempty"`

	// Pagination
	Page                 int     `form:"page" json:"page,omitempty"`
	PageSize             int     `form:"pageSize" json:"pageSize,omitempty"`

	// Sorting
	OrderBy              string  `form:"orderBy" json:"orderBy,omitempty"` // created_at, updated_at, gray_ratio
	Order                string  `form:"order" json:"order,omitempty"`     // asc, desc
}

// GrayReleaseListResponse 灰度发布记录列表响应
type GrayReleaseListResponse struct {
	Total                int64           `json:"total"`
	Page                 int             `json:"page"`
	PageSize             int             `json:"pageSize"`
	GrayReleases         []GrayRelease   `json:"grayReleases"`
}
