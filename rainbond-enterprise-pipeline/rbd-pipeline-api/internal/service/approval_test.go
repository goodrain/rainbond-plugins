package service

import (
	"context"
	"testing"
	"time"

	"github.com/goodrain/rbd-pipeline/api/pkg/k8s"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestEvaluateApprovalStatus_Any(t *testing.T) {
	service := &ApprovalService{}

	tests := []struct {
		name           string
		approvalStatus *k8s.ApprovalStatus
		action         string
		expectedStatus string
		expectError    bool
	}{
		{
			name: "any strategy - approve action",
			approvalStatus: &k8s.ApprovalStatus{
				Strategy:  "any",
				Approvers: []string{"user1", "user2"},
			},
			action:         "approve",
			expectedStatus: "approved",
			expectError:    false,
		},
		{
			name: "any strategy - reject action",
			approvalStatus: &k8s.ApprovalStatus{
				Strategy:  "any",
				Approvers: []string{"user1", "user2"},
			},
			action:         "reject",
			expectedStatus: "rejected",
			expectError:    false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			status, err := service.evaluateApprovalStatus(tt.approvalStatus, tt.action)
			if (err != nil) != tt.expectError {
				t.Errorf("evaluateApprovalStatus() error = %v, expectError %v", err, tt.expectError)
				return
			}
			if status != tt.expectedStatus {
				t.Errorf("evaluateApprovalStatus() = %v, want %v", status, tt.expectedStatus)
			}
		})
	}
}

func TestEvaluateApprovalStatus_All(t *testing.T) {
	service := &ApprovalService{}

	tests := []struct {
		name           string
		approvalStatus *k8s.ApprovalStatus
		action         string
		expectedStatus string
		expectError    bool
	}{
		{
			name: "all strategy - first approval, still pending",
			approvalStatus: &k8s.ApprovalStatus{
				Strategy:  "all",
				Approvers: []string{"user1", "user2", "user3"},
				ApprovalRecords: []k8s.ApprovalRecord{
					{Approver: "user1", Action: "approve"},
				},
			},
			action:         "approve",
			expectedStatus: "pending",
			expectError:    false,
		},
		{
			name: "all strategy - all approved",
			approvalStatus: &k8s.ApprovalStatus{
				Strategy:  "all",
				Approvers: []string{"user1", "user2"},
				ApprovalRecords: []k8s.ApprovalRecord{
					{Approver: "user1", Action: "approve"},
					{Approver: "user2", Action: "approve"},
				},
			},
			action:         "approve",
			expectedStatus: "approved",
			expectError:    false,
		},
		{
			name: "all strategy - one rejection",
			approvalStatus: &k8s.ApprovalStatus{
				Strategy:  "all",
				Approvers: []string{"user1", "user2"},
				ApprovalRecords: []k8s.ApprovalRecord{
					{Approver: "user1", Action: "approve"},
					{Approver: "user2", Action: "reject"},
				},
			},
			action:         "reject",
			expectedStatus: "rejected",
			expectError:    false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			status, err := service.evaluateApprovalStatus(tt.approvalStatus, tt.action)
			if (err != nil) != tt.expectError {
				t.Errorf("evaluateApprovalStatus() error = %v, expectError %v", err, tt.expectError)
				return
			}
			if status != tt.expectedStatus {
				t.Errorf("evaluateApprovalStatus() = %v, want %v", status, tt.expectedStatus)
			}
		})
	}
}

func TestEvaluateApprovalStatus_UnknownStrategy(t *testing.T) {
	service := &ApprovalService{}

	approvalStatus := &k8s.ApprovalStatus{
		Strategy:  "unknown",
		Approvers: []string{"user1"},
	}

	_, err := service.evaluateApprovalStatus(approvalStatus, "approve")
	if err == nil {
		t.Error("evaluateApprovalStatus() expected error for unknown strategy, got nil")
	}
}

func TestContains(t *testing.T) {
	tests := []struct {
		name     string
		slice    []string
		item     string
		expected bool
	}{
		{
			name:     "item exists",
			slice:    []string{"user1", "user2", "user3"},
			item:     "user2",
			expected: true,
		},
		{
			name:     "item does not exist",
			slice:    []string{"user1", "user2", "user3"},
			item:     "user4",
			expected: false,
		},
		{
			name:     "empty slice",
			slice:    []string{},
			item:     "user1",
			expected: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			result := contains(tt.slice, tt.item)
			if result != tt.expected {
				t.Errorf("contains() = %v, want %v", result, tt.expected)
			}
		})
	}
}

// MockK8sClient for testing
type MockK8sClient struct {
	workflowStatus *k8s.WorkflowStatus
	updateError    error
}

func (m *MockK8sClient) GetWorkflowStatus(ctx context.Context, name string) (*k8s.WorkflowStatus, error) {
	return m.workflowStatus, nil
}

func (m *MockK8sClient) UpdateWorkflowStatus(ctx context.Context, name string, status *k8s.WorkflowStatus) error {
	m.workflowStatus = status
	return m.updateError
}

func TestProcessApproval_Success(t *testing.T) {
	now := time.Now().Unix()
	timeout := now + 3600

	mockClient := &MockK8sClient{
		workflowStatus: &k8s.WorkflowStatus{
			ApprovalStatus: &k8s.ApprovalStatus{
				TaskIdentifier:  "task-1",
				Status:          "pending",
				Approvers:       []string{"user1", "user2"},
				Strategy:        "any",
				TimeoutAt:       &timeout,
				ApprovalRecords: []k8s.ApprovalRecord{},
			},
		},
	}

	service := &ApprovalService{
		k8sClient: mockClient,
	}

	req := ApprovalRequest{
		WorkflowName: "test-workflow",
		TaskID:       "task-1",
		ApproverID:   "user1",
		Action:       "approve",
		Comment:      "LGTM",
	}

	err := service.ProcessApproval(context.Background(), req)
	if err != nil {
		t.Errorf("ProcessApproval() unexpected error: %v", err)
	}

	// Verify status was updated
	if mockClient.workflowStatus.ApprovalStatus.Status != "approved" {
		t.Errorf("Expected status 'approved', got '%s'", mockClient.workflowStatus.ApprovalStatus.Status)
	}

	// Verify approval record was added
	if len(mockClient.workflowStatus.ApprovalStatus.ApprovalRecords) != 1 {
		t.Errorf("Expected 1 approval record, got %d", len(mockClient.workflowStatus.ApprovalStatus.ApprovalRecords))
	}

	record := mockClient.workflowStatus.ApprovalStatus.ApprovalRecords[0]
	if record.Approver != "user1" || record.Action != "approve" || record.Comment != "LGTM" {
		t.Errorf("Approval record mismatch: %+v", record)
	}
}

func TestProcessApproval_InvalidApprover(t *testing.T) {
	timeout := time.Now().Unix() + 3600

	mockClient := &MockK8sClient{
		workflowStatus: &k8s.WorkflowStatus{
			ApprovalStatus: &k8s.ApprovalStatus{
				TaskIdentifier:  "task-1",
				Status:          "pending",
				Approvers:       []string{"user1", "user2"},
				Strategy:        "any",
				TimeoutAt:       &timeout,
				ApprovalRecords: []k8s.ApprovalRecord{},
			},
		},
	}

	service := &ApprovalService{
		k8sClient: mockClient,
	}

	req := ApprovalRequest{
		WorkflowName: "test-workflow",
		TaskID:       "task-1",
		ApproverID:   "user3", // Not in approvers list
		Action:       "approve",
	}

	err := service.ProcessApproval(context.Background(), req)
	if err == nil {
		t.Error("ProcessApproval() expected error for invalid approver, got nil")
	}
}

func TestProcessApproval_DuplicateApproval(t *testing.T) {
	timeout := time.Now().Unix() + 3600

	mockClient := &MockK8sClient{
		workflowStatus: &k8s.WorkflowStatus{
			ApprovalStatus: &k8s.ApprovalStatus{
				TaskIdentifier: "task-1",
				Status:         "pending",
				Approvers:      []string{"user1", "user2"},
				Strategy:       "all",
				TimeoutAt:      &timeout,
				ApprovalRecords: []k8s.ApprovalRecord{
					{Approver: "user1", Action: "approve", Timestamp: metav1.Now()},
				},
			},
		},
	}

	service := &ApprovalService{
		k8sClient: mockClient,
	}

	req := ApprovalRequest{
		WorkflowName: "test-workflow",
		TaskID:       "task-1",
		ApproverID:   "user1", // Already approved
		Action:       "approve",
	}

	err := service.ProcessApproval(context.Background(), req)
	if err == nil {
		t.Error("ProcessApproval() expected error for duplicate approval, got nil")
	}
}

func TestProcessApproval_Timeout(t *testing.T) {
	pastTimeout := time.Now().Unix() - 3600 // 1 hour ago

	mockClient := &MockK8sClient{
		workflowStatus: &k8s.WorkflowStatus{
			ApprovalStatus: &k8s.ApprovalStatus{
				TaskIdentifier:  "task-1",
				Status:          "pending",
				Approvers:       []string{"user1"},
				Strategy:        "any",
				TimeoutAt:       &pastTimeout,
				ApprovalRecords: []k8s.ApprovalRecord{},
			},
		},
	}

	service := &ApprovalService{
		k8sClient: mockClient,
	}

	req := ApprovalRequest{
		WorkflowName: "test-workflow",
		TaskID:       "task-1",
		ApproverID:   "user1",
		Action:       "approve",
	}

	err := service.ProcessApproval(context.Background(), req)
	if err == nil {
		t.Error("ProcessApproval() expected error for timeout, got nil")
	}

	// Verify status was updated to timeout
	if mockClient.workflowStatus.ApprovalStatus.Status != "timeout" {
		t.Errorf("Expected status 'timeout', got '%s'", mockClient.workflowStatus.ApprovalStatus.Status)
	}
}
