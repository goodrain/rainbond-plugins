package model

import (
	"database/sql/driver"
	"encoding/json"
	"time"
)

// TemplateSnapshot 模板快照（执行时的完整配置）
type TemplateSnapshot struct {
	UUID        string        `json:"uuid"`
	Name        string        `json:"name"`
	Description string        `json:"description"`
	Stages      []Stage       `json:"stages"`
	Triggers    []Trigger     `json:"triggers"`
}

// TemplateSnapshotJSON 自定义 JSON 类型
type TemplateSnapshotJSON TemplateSnapshot

// Scan implements sql.Scanner interface
func (t *TemplateSnapshotJSON) Scan(value interface{}) error {
	if value == nil {
		return nil
	}
	bytes, ok := value.([]byte)
	if !ok {
		return nil
	}
	return json.Unmarshal(bytes, t)
}

// Value implements driver.Valuer interface
func (t TemplateSnapshotJSON) Value() (driver.Value, error) {
	return json.Marshal(t)
}

// WorkflowExecution 流水线执行记录
type WorkflowExecution struct {
	ID               uint                 `gorm:"primaryKey" json:"id"`
	WorkflowCRName   string               `gorm:"uniqueIndex;size:255;not null" json:"workflowCrName"`
	TemplateID       uint                 `gorm:"not null;index" json:"templateId"`
	TemplateSnapshot TemplateSnapshotJSON `gorm:"type:json;not null" json:"templateSnapshot"` // 执行时的模板快照
	TriggerType      string               `gorm:"size:50;not null" json:"triggerType"`        // manual, schedule, template_version, webhook
	TriggeredBy      string               `gorm:"size:255" json:"triggeredBy"`
	Phase            string               `gorm:"size:50;not null;index;default:'Pending'" json:"phase"` // Pending, Running, Succeeded, Failed, Cancelled
	CurrentStage     *int                 `json:"currentStage,omitempty"`
	StartedAt        *time.Time           `json:"startedAt,omitempty"`
	CompletedAt      *time.Time           `json:"completedAt,omitempty"`
	LogPath          string               `gorm:"size:500" json:"logPath,omitempty"`
	CreatedAt        time.Time            `json:"createdAt"`
	UpdatedAt        time.Time            `json:"updatedAt"`

	// Relations
	Template *WorkflowTemplate `gorm:"foreignKey:TemplateID" json:"-"`
}

// TableName specifies table name
func (WorkflowExecution) TableName() string {
	return "workflow_executions"
}
