package service

import "testing"

func TestObservedExecutionPhaseUsesStoredStateOnlyBeforeKubernetesStatusExists(t *testing.T) {
	for _, test := range []struct{ observed, stored, expected string }{
		{"", "Pending", "Pending"},
		{"", "Cancelled", "Cancelled"},
		{"Running", "Pending", "Running"},
		{"Succeeded", "Running", "Succeeded"},
		{"FuturePhase", "Pending", "FuturePhase"},
		{"", "", ""},
	} {
		if got := observedExecutionPhase(test.observed, test.stored); got != test.expected {
			t.Fatalf("observed=%q stored=%q: expected %q, got %q", test.observed, test.stored, test.expected, got)
		}
	}
}
