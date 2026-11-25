package service

import (
	"context"
	"fmt"
	"time"

	"github.com/goodrain/rbd-pipeline/api/pkg/k8s"
	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

type approvalWorkflowClient interface {
	GetWorkflowStatus(context.Context, string) (*k8s.WorkflowStatus, error)
	UpdateWorkflowStatus(context.Context, string, *k8s.WorkflowStatus) error
}

// ApprovalService handles approval workflow logic
type ApprovalService struct {
	k8sClient approvalWorkflowClient
}

// NewApprovalService creates a new approval service
func NewApprovalService(k8sClient *k8s.Client) *ApprovalService {
	return &ApprovalService{
		k8sClient: k8sClient,
	}
}

// ApprovalRequest represents an approval action request
type ApprovalRequest struct {
	WorkflowName string
	TaskID       string
	ApproverID   string
	Action       string // approve or reject
	Comment      string
}

// ProcessApproval processes an approval action and updates the Workflow CR
func (s *ApprovalService) ProcessApproval(ctx context.Context, req ApprovalRequest) error {
	logrus.Infof("Processing approval: workflow=%s, task=%s, approver=%s, action=%s",
		req.WorkflowName, req.TaskID, req.ApproverID, req.Action)

	// Get workflow status
	status, err := s.k8sClient.GetWorkflowStatus(ctx, req.WorkflowName)
	if err != nil {
		return fmt.Errorf("failed to get workflow status: %w", err)
	}

	// Check if approval status exists
	if status.ApprovalStatus == nil {
		return fmt.Errorf("no approval status found in workflow")
	}

	approvalStatus := status.ApprovalStatus

	// Verify task identifier matches
	if approvalStatus.TaskIdentifier != req.TaskID {
		return fmt.Errorf("task identifier mismatch: expected %s, got %s",
			approvalStatus.TaskIdentifier, req.TaskID)
	}

	// Check if approval is still pending
	if approvalStatus.Status != "pending" {
		return fmt.Errorf("approval is not pending, current status: %s", approvalStatus.Status)
	}

	// Check if approver is in the approvers list
	if !contains(approvalStatus.Approvers, req.ApproverID) {
		return fmt.Errorf("approver %s is not in the approvers list", req.ApproverID)
	}

	// Check if approver has already acted
	for _, record := range approvalStatus.ApprovalRecords {
		if record.Approver == req.ApproverID {
			return fmt.Errorf("approver %s has already acted", req.ApproverID)
		}
	}

	// Check timeout
	if approvalStatus.TimeoutAt != nil && time.Now().Unix() > *approvalStatus.TimeoutAt {
		approvalStatus.Status = "timeout"
		if err := s.k8sClient.UpdateWorkflowStatus(ctx, req.WorkflowName, status); err != nil {
			return fmt.Errorf("failed to update workflow status to timeout: %w", err)
		}
		return fmt.Errorf("approval has timed out")
	}

	// Add approval record
	now := metav1.Now()
	approvalStatus.ApprovalRecords = append(approvalStatus.ApprovalRecords, k8s.ApprovalRecord{
		Approver:  req.ApproverID,
		Action:    req.Action,
		Timestamp: now,
		Comment:   req.Comment,
	})

	// Determine final status based on strategy
	finalStatus, err := s.evaluateApprovalStatus(approvalStatus, req.Action)
	if err != nil {
		return fmt.Errorf("failed to evaluate approval status: %w", err)
	}

	approvalStatus.Status = finalStatus

	// Update workflow CR
	if err := s.k8sClient.UpdateWorkflowStatus(ctx, req.WorkflowName, status); err != nil {
		return fmt.Errorf("failed to update workflow status: %w", err)
	}

	logrus.Infof("Approval status updated: workflow=%s, task=%s, status=%s",
		req.WorkflowName, req.TaskID, finalStatus)

	return nil
}

// evaluateApprovalStatus determines the final approval status based on strategy
func (s *ApprovalService) evaluateApprovalStatus(status *k8s.ApprovalStatus, action string) (string, error) {
	switch status.Strategy {
	case "any":
		// Any single approval or rejection determines the result
		if action == "approve" {
			return "approved", nil
		}
		return "rejected", nil

	case "all":
		// Count approvals and rejections
		approveCount := 0
		rejectCount := 0
		for _, record := range status.ApprovalRecords {
			if record.Action == "approve" {
				approveCount++
			} else if record.Action == "reject" {
				rejectCount++
			}
		}

		// If any rejection, the approval is rejected
		if rejectCount > 0 {
			return "rejected", nil
		}

		// If all approvers have approved, the approval is approved
		if approveCount == len(status.Approvers) {
			return "approved", nil
		}

		// Otherwise, still pending
		return "pending", nil

	default:
		return "", fmt.Errorf("unknown approval strategy: %s", status.Strategy)
	}
}

// contains checks if a string is in a slice
func contains(slice []string, item string) bool {
	for _, s := range slice {
		if s == item {
			return true
		}
	}
	return false
}
