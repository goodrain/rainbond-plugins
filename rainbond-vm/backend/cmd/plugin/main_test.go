package main

import "testing"

func TestNormalizeEdition(t *testing.T) {
	got, err := normalizeEdition(" FREE ")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if got != EditionFree {
		t.Fatalf("expected %q, got %q", EditionFree, got)
	}
}

func TestNormalizeEditionRejectsUnknownValues(t *testing.T) {
	if _, err := normalizeEdition("pro"); err == nil {
		t.Fatal("expected error for unknown edition")
	}
}
