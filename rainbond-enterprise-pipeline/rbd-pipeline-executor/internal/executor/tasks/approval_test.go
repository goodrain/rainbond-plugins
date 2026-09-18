package tasks

import (
	"strings"
	"testing"

	"github.com/sirupsen/logrus"
)

func TestParseApprovalConfig(t *testing.T) {
	executor := &ApprovalExecutor{
		config: TaskConfig{
			Logger: logrus.New(),
		},
	}

	t.Setenv("LARK_APPROVAL_CODE", "approval-code")
	t.Setenv("LARK_USER_ID", "user-1")
	t.Setenv("LARK_APP_ID", "test-app-id")
	t.Setenv("LARK_APP_SECRET", "test-app-secret")

	config := map[string]interface{}{
		"approval_title":       "Test Approval",
		"approval_description": "Please approve this workflow",
		"approvers":            []interface{}{"user1", "user2"},
		"timeout":              3600,
	}

	approvalConfig, err := executor.parseConfig(config)
	if err != nil {
		t.Fatalf("parseConfig() error = %v", err)
	}

	if approvalConfig.ApprovalTitle != "Test Approval" {
		t.Fatalf("expected approval title, got %q", approvalConfig.ApprovalTitle)
	}
	if approvalConfig.ApprovalDescription != "Please approve this workflow" {
		t.Fatalf("expected approval description, got %q", approvalConfig.ApprovalDescription)
	}
	if len(approvalConfig.Approvers) != 2 {
		t.Fatalf("expected 2 approvers, got %d", len(approvalConfig.Approvers))
	}
	if approvalConfig.Timeout != 3600 {
		t.Fatalf("expected timeout 3600, got %d", approvalConfig.Timeout)
	}
	if approvalConfig.approvalCode != "approval-code" {
		t.Fatalf("expected approval code from env, got %q", approvalConfig.approvalCode)
	}
	if approvalConfig.userID != "user-1" {
		t.Fatalf("expected user id from env, got %q", approvalConfig.userID)
	}
	if approvalConfig.appID != "test-app-id" {
		t.Fatalf("expected appID from env, got %q", approvalConfig.appID)
	}
	if approvalConfig.appSecret != "test-app-secret" {
		t.Fatalf("expected appSecret from env, got %q", approvalConfig.appSecret)
	}
}

func TestValidateApprovalConfig(t *testing.T) {
	executor := &ApprovalExecutor{
		config: TaskConfig{
			Logger: logrus.New(),
		},
	}

	tests := []struct {
		name        string
		config      *ApprovalConfig
		expectError bool
		errorMsg    string
	}{
		{
			name: "valid config",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{"user1", "user2"},
				Timeout:             3600,
				approvalCode:        "approval-code",
				userID:              "user-1",
				appID:               "app-id",
				appSecret:           "app-secret",
			},
		},
		{
			name: "missing approval code",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{"user1"},
				Timeout:             3600,
				userID:              "user-1",
				appID:               "app-id",
				appSecret:           "app-secret",
			},
			expectError: true,
			errorMsg:    "LARK_APPROVAL_CODE",
		},
		{
			name: "missing user id",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{"user1"},
				Timeout:             3600,
				approvalCode:        "approval-code",
				appID:               "app-id",
				appSecret:           "app-secret",
			},
			expectError: true,
			errorMsg:    "LARK_USER_ID",
		},
		{
			name: "missing app id",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{"user1"},
				Timeout:             3600,
				approvalCode:        "approval-code",
				userID:              "user-1",
				appSecret:           "app-secret",
			},
			expectError: true,
			errorMsg:    "LARK_APP_ID",
		},
		{
			name: "missing app secret",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{"user1"},
				Timeout:             3600,
				approvalCode:        "approval-code",
				userID:              "user-1",
				appID:               "app-id",
			},
			expectError: true,
			errorMsg:    "LARK_APP_SECRET",
		},
		{
			name: "missing title",
			config: &ApprovalConfig{
				ApprovalDescription: "Description",
				Approvers:           []string{"user1"},
				Timeout:             3600,
				approvalCode:        "approval-code",
				userID:              "user-1",
				appID:               "app-id",
				appSecret:           "app-secret",
			},
			expectError: true,
			errorMsg:    "approval_title",
		},
		{
			name: "missing description",
			config: &ApprovalConfig{
				ApprovalTitle: "Title",
				Approvers:     []string{"user1"},
				Timeout:       3600,
				approvalCode:  "approval-code",
				userID:        "user-1",
				appID:         "app-id",
				appSecret:     "app-secret",
			},
			expectError: true,
			errorMsg:    "approval_description",
		},
		{
			name: "empty approvers",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{},
				Timeout:             3600,
				approvalCode:        "approval-code",
				userID:              "user-1",
				appID:               "app-id",
				appSecret:           "app-secret",
			},
			expectError: true,
			errorMsg:    "approver",
		},
		{
			name: "timeout too small",
			config: &ApprovalConfig{
				ApprovalTitle:       "Title",
				ApprovalDescription: "Description",
				Approvers:           []string{"user1"},
				Timeout:             59,
				approvalCode:        "approval-code",
				userID:              "user-1",
				appID:               "app-id",
				appSecret:           "app-secret",
			},
			expectError: true,
			errorMsg:    "timeout",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := executor.validateConfig(tt.config)
			if (err != nil) != tt.expectError {
				t.Fatalf("validateConfig() error = %v, expectError %v", err, tt.expectError)
			}
			if tt.expectError && err != nil && !strings.Contains(err.Error(), tt.errorMsg) {
				t.Fatalf("expected error to contain %q, got %q", tt.errorMsg, err.Error())
			}
		})
	}
}
