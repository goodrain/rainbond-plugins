package main

import (
	"os"
	"path/filepath"
	"testing"
)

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

func TestResolvePluginNamespaceUsesEnvFirst(t *testing.T) {
	t.Setenv("POD_NAMESPACE", "plugin-ns")

	got := resolvePluginNamespace(filepath.Join(t.TempDir(), "namespace"))

	if got != "plugin-ns" {
		t.Fatalf("expected namespace from env, got %q", got)
	}
}

func TestResolvePluginNamespaceReadsServiceAccountNamespace(t *testing.T) {
	t.Setenv("POD_NAMESPACE", "")
	namespaceFile := filepath.Join(t.TempDir(), "namespace")
	if err := os.WriteFile(namespaceFile, []byte("runtime-ns\n"), 0644); err != nil {
		t.Fatalf("write namespace file: %v", err)
	}

	got := resolvePluginNamespace(namespaceFile)

	if got != "runtime-ns" {
		t.Fatalf("expected namespace from service account file, got %q", got)
	}
}

func TestOptionalBoolEnv(t *testing.T) {
	t.Setenv("NETWORK_POLICY_ENABLED", "false")

	got := optionalBoolEnv("NETWORK_POLICY_ENABLED")

	if got == nil || *got {
		t.Fatalf("expected explicit false bool env, got %#v", got)
	}
}
