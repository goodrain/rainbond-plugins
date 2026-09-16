package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// WorkflowSpec defines the desired state of Workflow
type WorkflowSpec struct {
	// Name is the workflow name
	Name string `json:"name"`

	// Description is the workflow description
	Description string `json:"description,omitempty"`

	// Cancelled indicates if the workflow should be cancelled
	Cancelled bool `json:"cancelled,omitempty"`

	// Parameters are execution parameters for variable substitution
	Parameters map[string]interface{} `json:"parameters,omitempty"`

	// Stages are the pipeline stages
	Stages []Stage `json:"stages"`
}

// Stage represents a pipeline stage
type Stage struct {
	// Name is the stage name
	Name string `json:"name"`

	// TaskLayout defines how tasks are executed (serial or parallel)
	TaskLayout string `json:"taskLayout,omitempty"`

	// Tasks are the list of tasks in this stage
	Tasks []Task `json:"tasks"`
}

// Task represents a single task in a stage
type Task struct {
	// Type is the task type (deploy, approval, notification, etc.)
	Type string `json:"type"`

	// Name is the task name
	Name string `json:"name"`

	// Config is the task-specific configuration
	Config map[string]interface{} `json:"config,omitempty"`
}

// WorkflowStatus defines the observed state of Workflow
type WorkflowStatus struct {
	// Phase is the workflow execution phase
	Phase WorkflowPhase `json:"phase,omitempty"`

	// StartTime is when the workflow started
	StartTime *metav1.Time `json:"startTime,omitempty"`

	// CompletionTime is when the workflow completed
	CompletionTime *metav1.Time `json:"completionTime,omitempty"`

	// CurrentStage is the index of the currently executing stage
	CurrentStage int `json:"currentStage,omitempty"`

	// StageStatuses contains the status of each stage
	StageStatuses []StageStatus `json:"stageStatuses,omitempty"`

	// Message provides additional information about the workflow state
	Message string `json:"message,omitempty"`

	// Reason provides a brief reason for the workflow state
	Reason string `json:"reason,omitempty"`

	// Conditions represent the latest available observations of the workflow's state
	Conditions []metav1.Condition `json:"conditions,omitempty"`

	// ApprovalStatus contains approval task status (if any)
	ApprovalStatus *ApprovalStatus `json:"approvalStatus,omitempty"`
}

// ApprovalStatus represents the status of an approval task
type ApprovalStatus struct {
	// TaskIdentifier identifies the approval task (e.g., "stage-1-task-2")
	TaskIdentifier string `json:"taskIdentifier"`

	// Status is the approval status: pending, approved, rejected, timeout
	Status string `json:"status"`

	// Approvers is the list of approver user IDs
	Approvers []string `json:"approvers"`

	// ApprovalRecords contains all approval actions
	ApprovalRecords []ApprovalRecord `json:"approvalRecords,omitempty"`

	// Strategy is the approval strategy: any (default), all
	Strategy string `json:"strategy"`

	// TimeoutAt is the Unix timestamp when approval times out
	TimeoutAt *int64 `json:"timeoutAt,omitempty"`

	// MessageId is the Lark message ID for updating card status
	MessageId string `json:"messageId,omitempty"`
}

// ApprovalRecord represents a single approval action
type ApprovalRecord struct {
	// Approver is the user ID who performed the action
	Approver string `json:"approver"`

	// Action is the approval action: approved, rejected
	Action string `json:"action"`

	// Comment is an optional comment from the approver
	Comment string `json:"comment,omitempty"`

	// ApprovedAt is when the action was performed
	ApprovedAt *metav1.Time `json:"approvedAt"`
}

// StageStatus represents the status of a stage
type StageStatus struct {
	// Name is the stage name
	Name string `json:"name"`

	// Index is the stage index
	Index int `json:"index"`

	// Phase is the stage execution phase
	Phase WorkflowPhase `json:"phase,omitempty"`

	// StartTime is when the stage started
	StartTime *metav1.Time `json:"startTime,omitempty"`

	// CompletionTime is when the stage completed
	CompletionTime *metav1.Time `json:"completionTime,omitempty"`

	// TaskStatuses contains the status of each task
	TaskStatuses []TaskStatus `json:"taskStatuses,omitempty"`
}

// TaskStatus represents the status of a task
type TaskStatus struct {
	// Name is the task name
	Name string `json:"name"`

	// Type is the task type
	Type string `json:"type"`

	// Phase is the task execution phase
	Phase WorkflowPhase `json:"phase,omitempty"`

	// StartTime is when the task started
	StartTime *metav1.Time `json:"startTime,omitempty"`

	// CompletionTime is when the task completed
	CompletionTime *metav1.Time `json:"completionTime,omitempty"`

	// RetryCount is the number of retries
	RetryCount int `json:"retryCount,omitempty"`

	// JobName is the associated Kubernetes Job name
	JobName string `json:"jobName,omitempty"`

	// Message provides additional information
	Message string `json:"message,omitempty"`

	// Reason provides a brief reason for the task state
	Reason string `json:"reason,omitempty"`
}

// WorkflowPhase represents the phase of a workflow, stage, or task
type WorkflowPhase string

const (
	// PhasePending means the resource is waiting to be executed
	PhasePending WorkflowPhase = "Pending"

	// PhaseRunning means the resource is currently executing
	PhaseRunning WorkflowPhase = "Running"

	// PhaseSucceeded means the resource completed successfully
	PhaseSucceeded WorkflowPhase = "Succeeded"

	// PhaseFailed means the resource failed
	PhaseFailed WorkflowPhase = "Failed"

	// PhaseCancelled means the resource was cancelled
	PhaseCancelled WorkflowPhase = "Cancelled"

	// PhaseSkipped means the resource was skipped
	PhaseSkipped WorkflowPhase = "Skipped"

	// PhaseWaiting means the resource is waiting (e.g., for approval)
	PhaseWaiting WorkflowPhase = "Waiting"
)

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:shortName=wf
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="Stage",type=string,JSONPath=`.status.currentStage`
// +kubebuilder:printcolumn:name="Started",type=date,JSONPath=`.status.startTime`
// +kubebuilder:printcolumn:name="Completed",type=date,JSONPath=`.status.completionTime`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// Workflow is the Schema for the workflows API
type Workflow struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   WorkflowSpec   `json:"spec,omitempty"`
	Status WorkflowStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// WorkflowList contains a list of Workflow
type WorkflowList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Workflow `json:"items"`
}

func init() {
	SchemeBuilder.Register(&Workflow{}, &WorkflowList{})
}
