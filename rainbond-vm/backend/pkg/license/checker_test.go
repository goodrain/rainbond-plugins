package license

import "testing"

func TestChecker_MessageUsesLatestResult(t *testing.T) {
	checker := &Checker{}
	checker.setResult(&CheckResult{Valid: false, Message: "license expired"})

	if checker.Message() != "license expired" {
		t.Fatalf("unexpected message %q", checker.Message())
	}
}
