package model

import (
	"database/sql/driver"
	"encoding/json"
	"time"

	"gorm.io/gorm"
)

// Stage 阶段定义
type Stage struct {
	Name       string `json:"name" yaml:"name"`
	TaskLayout string `json:"taskLayout" yaml:"taskLayout"` // serial, parallel
	Tasks      []Task `json:"tasks" yaml:"tasks"`
}

// Task 任务定义
type Task struct {
	Type   string                 `json:"type" yaml:"type"`
	Name   string                 `json:"name" yaml:"name"`
	Config map[string]interface{} `json:"config" yaml:"config"`
}

// Trigger 触发器配置
type Trigger struct {
	Type    string                 `json:"type" yaml:"type"`       // schedule, template_version, webhook
	Name    string                 `json:"name" yaml:"name"`       // 触发器名称
	Enabled bool                   `json:"enabled" yaml:"enabled"` // 是否启用
	Config  map[string]interface{} `json:"config" yaml:"config"`   // 触发器配置
}

// WorkflowTemplate 流水线模板（画板配置）
// 包含流水线主体（stages）和触发器配置（triggers）
type WorkflowTemplate struct {
	ID          uint           `gorm:"primaryKey" json:"id"`
	UUID        string         `gorm:"uniqueIndex;size:36;not null" json:"uuid"`
	Name        string         `gorm:"size:255;not null;index" json:"name"`
	Description string         `gorm:"type:text" json:"description"`
	Stages      StagesJSON     `gorm:"type:json;not null" json:"stages"`
	Triggers    TriggersJSON   `gorm:"type:json" json:"triggers"` // 触发器配置（直接存储在模板中）
	CreatedAt   time.Time      `json:"createdAt"`
	UpdatedAt   time.Time      `json:"updatedAt"`
	DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`

	// Relations (用于查询，不在JSON中返回)
	Executions []WorkflowExecution `gorm:"foreignKey:TemplateID" json:"-"`
}

// StagesJSON 自定义 JSON 类型
type StagesJSON []Stage

// Scan implements sql.Scanner interface
func (s *StagesJSON) Scan(value interface{}) error {
	if value == nil {
		*s = []Stage{}
		return nil
	}
	bytes, ok := value.([]byte)
	if !ok {
		return nil
	}
	return json.Unmarshal(bytes, s)
}

// Value implements driver.Valuer interface
func (s StagesJSON) Value() (driver.Value, error) {
	if len(s) == 0 {
		return "[]", nil
	}
	return json.Marshal(s)
}

// TriggersJSON 触发器 JSON 类型
type TriggersJSON []Trigger

// Scan implements sql.Scanner interface
func (t *TriggersJSON) Scan(value interface{}) error {
	if value == nil {
		*t = []Trigger{}
		return nil
	}
	bytes, ok := value.([]byte)
	if !ok {
		return nil
	}
	return json.Unmarshal(bytes, t)
}

// Value implements driver.Valuer interface
func (t TriggersJSON) Value() (driver.Value, error) {
	if len(t) == 0 {
		return "[]", nil
	}
	return json.Marshal(t)
}

// TableName specifies table name
func (WorkflowTemplate) TableName() string {
	return "workflow_templates"
}
