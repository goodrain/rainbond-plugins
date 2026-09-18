package types

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Workflow types (simplified version for executor)
// These match the CRD but don't require controller-runtime

type Workflow struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              WorkflowSpec   `json:"spec,omitempty"`
	Status            WorkflowStatus `json:"status,omitempty"`
}

type WorkflowSpec struct {
	Name        string                 `json:"name"`
	Description string                 `json:"description,omitempty"`
	Cancelled   bool                   `json:"cancelled,omitempty"`
	Parameters  map[string]interface{} `json:"parameters,omitempty"`
	Stages      []Stage                `json:"stages"`
}

type Stage struct {
	Name       string `json:"name"`
	TaskLayout string `json:"taskLayout,omitempty"`
	Tasks      []Task `json:"tasks"`
}

type Task struct {
	Type   string                 `json:"type"`
	Name   string                 `json:"name"`
	Config map[string]interface{} `json:"config,omitempty"`
}

type WorkflowStatus struct {
	Phase          string        `json:"phase,omitempty"`
	StartTime      *metav1.Time  `json:"startTime,omitempty"`
	CompletionTime *metav1.Time  `json:"completionTime,omitempty"`
	CurrentStage   int           `json:"currentStage,omitempty"`
	StageStatuses  []StageStatus `json:"stageStatuses,omitempty"`
	Message        string        `json:"message,omitempty"`
	Reason         string        `json:"reason,omitempty"`
	Conditions     []interface{} `json:"conditions,omitempty"`
}

type StageStatus struct {
	Name           string       `json:"name"`
	Index          int          `json:"index"`
	Phase          string       `json:"phase,omitempty"`
	StartTime      *metav1.Time `json:"startTime,omitempty"`
	CompletionTime *metav1.Time `json:"completionTime,omitempty"`
	TaskStatuses   []TaskStatus `json:"taskStatuses,omitempty"`
}

type TaskStatus struct {
	Name           string       `json:"name"`
	Type           string       `json:"type"`
	Phase          string       `json:"phase,omitempty"`
	StartTime      *metav1.Time `json:"startTime,omitempty"`
	CompletionTime *metav1.Time `json:"completionTime,omitempty"`
	RetryCount     int          `json:"retryCount,omitempty"`
	JobName        string       `json:"jobName,omitempty"`
	Message        string       `json:"message,omitempty"`
	Reason         string       `json:"reason,omitempty"`
}

// Phase constants
const (
	PhasePending   = "Pending"
	PhaseRunning   = "Running"
	PhaseSucceeded = "Succeeded"
	PhaseFailed    = "Failed"
	PhaseCancelled = "Cancelled"
	PhaseSkipped   = "Skipped"
	PhaseWaiting   = "Waiting"
)

// ApprovalStatus represents the approval status for a workflow task
type ApprovalStatus struct {
	TaskIdentifier  string           `json:"taskIdentifier"`
	Status          string           `json:"status"`
	Approvers       []string         `json:"approvers"`
	ApprovalRecords []ApprovalRecord `json:"approvalRecords,omitempty"`
	Strategy        string           `json:"strategy"`
	TimeoutAt       *int64           `json:"timeoutAt,omitempty"`
	MessageId       string           `json:"messageId,omitempty"`
}

// ApprovalRecord represents a single approval action
type ApprovalRecord struct {
	Approver  string       `json:"approver"`
	Action    string       `json:"action"`
	Timestamp *metav1.Time `json:"timestamp"`
	Comment   string       `json:"comment,omitempty"`
}
