package tasks

import (
	"strings"
	"testing"
)

func TestFormatLarkSendFailureHintForUserAvailability(t *testing.T) {
	message := formatLarkSendFailure(
		230013,
		"Bot has NO availability to this user.",
		"open_id",
		"ou_021501cbc35444a7f44100534dafb169",
	)

	expectedSnippets := []string{
		"230013",
		"Bot has NO availability to this user.",
		"机器人对该用户没有可用性",
		"机器人能力",
		"应用可用范围",
		"open_id",
		"ou_021501cbc35444a7f44100534dafb169",
	}

	for _, snippet := range expectedSnippets {
		if !strings.Contains(message, snippet) {
			t.Fatalf("expected formatted message to contain %q, got %q", snippet, message)
		}
	}
}

func TestFormatLarkSendFailureKeepsGenericErrorsCompact(t *testing.T) {
	message := formatLarkSendFailure(
		99991663,
		"app_access_token not found",
		"open_id",
		"ou_test",
	)

	if !strings.Contains(message, "99991663") {
		t.Fatalf("expected generic message to contain error code, got %q", message)
	}

	if !strings.Contains(message, "app_access_token not found") {
		t.Fatalf("expected generic message to contain original API message, got %q", message)
	}

	if strings.Contains(message, "应用可用范围") {
		t.Fatalf("expected generic message to avoid 230013-specific hints, got %q", message)
	}
}
