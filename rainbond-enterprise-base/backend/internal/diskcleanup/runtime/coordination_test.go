package runtime

import (
	"strings"
	"testing"
)

func TestLoopbackRestriction(t *testing.T) {
	for _, v := range []string{"127.0.0.1:8096", "localhost:8096", "[::1]:8096"} {
		if !loopbackHost(v) {
			t.Fatal(v)
		}
	}
	for _, v := range []string{":8096", "0.0.0.0:8096", "example.com:8096", "localhost.attacker.test:8096"} {
		if loopbackHost(v) {
			t.Fatal(v)
		}
	}
}

func TestAutomaticCoordinationUsesInstallationSignature(t *testing.T) {
	t.Setenv("CLEANUP_COORDINATION_URL", "")
	t.Setenv("CLEANUP_COORDINATION_TOKEN_FILE", "/must-not-read")
	t.Setenv("CLEANUP_CONSOLE_URL", "http://console.invalid")
	t.Setenv("CLEANUP_SOURCE_ENTERPRISE_ID", "enterprise")
	t.Setenv("CLEANUP_CONSOLE_ALLOW_HTTP", "true")
	cfg, enabled, err := coordinationConnection("region", []byte(strings.Repeat("fixture", 8)), true)
	if err != nil || !enabled || cfg.Token != "" || !cfg.Console.Configured() {
		t.Fatal("automatic connection requires region credential", err)
	}
	if _, enabled, err := coordinationConnection("region", []byte(strings.Repeat("fixture", 8)), false); err != nil || enabled {
		t.Fatal("automatic live connection enabled in local fixture mode")
	}
}
