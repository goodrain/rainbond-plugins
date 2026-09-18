package handler

import (
	"net/http"

	"github.com/goodrain/rbd-pipeline/api/internal/service"
	"github.com/labstack/echo/v4"
	"github.com/sirupsen/logrus"
)

// ApprovalCallbackRequest represents the approval callback request from Lark
type ApprovalCallbackRequest struct {
	Action     string `json:"action"`      // approve or reject
	WorkflowCR string `json:"workflow_cr"` // Workflow CR name
	TaskID     string `json:"task_id"`     // Task identifier
	ApproverID string `json:"approver_id"` // Approver user ID
	Comment    string `json:"comment"`     // Optional comment
}

// ApprovalCallbackResponse represents the response
type ApprovalCallbackResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
}

// HandleApprovalCallback handles approval callback from Lark interactive cards
func HandleApprovalCallback(c echo.Context) error {
	var req ApprovalCallbackRequest
	if err := c.Bind(&req); err != nil {
		logrus.Errorf("Failed to bind approval callback request: %v", err)
		return c.JSON(http.StatusBadRequest, ApprovalCallbackResponse{
			Success: false,
			Message: "Invalid request format",
		})
	}

	logrus.Infof("Received approval callback: action=%s, workflow=%s, task=%s, approver=%s",
		req.Action, req.WorkflowCR, req.TaskID, req.ApproverID)

	// Validate request
	if req.Action == "" || req.WorkflowCR == "" || req.TaskID == "" || req.ApproverID == "" {
		return c.JSON(http.StatusBadRequest, ApprovalCallbackResponse{
			Success: false,
			Message: "Missing required fields",
		})
	}

	if req.Action != "approve" && req.Action != "reject" {
		return c.JSON(http.StatusBadRequest, ApprovalCallbackResponse{
			Success: false,
			Message: "Invalid action, must be 'approve' or 'reject'",
		})
	}

	// Get approval service
	approvalService := GlobalHandler.ApprovalService
	if approvalService == nil {
		logrus.Error("ApprovalService not initialized")
		return c.JSON(http.StatusInternalServerError, ApprovalCallbackResponse{
			Success: false,
			Message: "Service not available",
		})
	}

	// Process approval
	err := approvalService.ProcessApproval(c.Request().Context(), service.ApprovalRequest{
		WorkflowName: req.WorkflowCR,
		TaskID:       req.TaskID,
		ApproverID:   req.ApproverID,
		Action:       req.Action,
		Comment:      req.Comment,
	})

	if err != nil {
		logrus.Errorf("Failed to process approval: %v", err)
		return c.JSON(http.StatusInternalServerError, ApprovalCallbackResponse{
			Success: false,
			Message: err.Error(),
		})
	}

	logrus.Infof("Approval processed successfully: %s by %s", req.Action, req.ApproverID)

	return c.JSON(http.StatusOK, ApprovalCallbackResponse{
		Success: true,
		Message: "Approval processed successfully",
	})
}
