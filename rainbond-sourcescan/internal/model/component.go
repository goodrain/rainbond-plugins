package model

import (
	"time"
)

type ScanStatus string

const (
	ScanStatusPending          ScanStatus = "pending"
	ScanStatusChecking         ScanStatus = "checking"
	ScanStatusPassed           ScanStatus = "passed"
	ScanStatusFailed           ScanStatus = "failed"
	ScanStatusQualityGateFailed ScanStatus = "quality-gate-failed" // Scan completed but quality gate failed
)

type Component struct {
	ID                   uint       `gorm:"primarykey" json:"id"`
	ComponentID          string     `gorm:"uniqueIndex;not null" json:"component_id"`
	ComponentName        string     `gorm:"not null" json:"component_name"`
	SonarQubeProjectKey  string     `gorm:"not null" json:"sonarqube_project_key"`
	Status               ScanStatus `gorm:"type:varchar(20);default:'pending'" json:"status"`
	CreatedAt            time.Time  `json:"created_at"`
	UpdatedAt            time.Time  `json:"updated_at"`
}

func (Component) TableName() string {
	return "components"
}
