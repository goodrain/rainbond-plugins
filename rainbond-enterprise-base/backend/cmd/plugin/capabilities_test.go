package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCapabilitiesAdvertiseOnlyPackagedCleanupExecutors(t *testing.T) {
	root := t.TempDir()
	if capabilities := pluginCapabilities(root); capabilities.CleanupInstallationProtocol != 0 {
		t.Fatal("missing executors advertised as installable")
	}
	for _, name := range []string{"node-inventory", "node-cleanup"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("fixture executable"), 0755); err != nil {
			t.Fatal(err)
		}
	}
	if capabilities := pluginCapabilities(root); capabilities.Protocol != 1 || capabilities.CleanupInstallationProtocol != 1 || capabilities.NodeImageCleanupProtocol != 1 {
		t.Fatal("packaged cleanup was not advertised", capabilities)
	}
	if err := os.Chmod(filepath.Join(root, "node-cleanup"), 0644); err != nil {
		t.Fatal(err)
	}
	if capabilities := pluginCapabilities(root); capabilities.CleanupInstallationProtocol != 0 {
		t.Fatal("non-executable helper advertised as usable")
	}
}
