package accessgate

import "testing"

func TestFreeGate_AllowsRequests(t *testing.T) {
	gate := NewFree()

	if !gate.Allowed() {
		t.Fatal("expected free gate to allow requests")
	}

	if gate.Message() != "ok" {
		t.Fatalf("expected ok message, got %q", gate.Message())
	}
}
