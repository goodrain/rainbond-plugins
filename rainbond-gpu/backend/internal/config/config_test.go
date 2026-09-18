package config

import "testing"

func TestDefaultWebhookConfigUses443(t *testing.T) {
	t.Setenv("WEBHOOK_HOST", "")
	t.Setenv("WEBHOOK_PORT", "")
	t.Setenv("WEBHOOK_CERT_FILE", "")
	t.Setenv("WEBHOOK_KEY_FILE", "")
	t.Setenv("WEBHOOK_SERVER_NAME", "")

	cfg := DefaultConfig()

	if cfg.Webhook.Host != "0.0.0.0" {
		t.Fatalf("expected default Webhook host 0.0.0.0, got %q", cfg.Webhook.Host)
	}
	if cfg.Webhook.Port != 443 {
		t.Fatalf("expected default Webhook port 443, got %d", cfg.Webhook.Port)
	}
	if cfg.Webhook.CertFile != "/app/tls/tls.crt" {
		t.Fatalf("unexpected default certificate path %q", cfg.Webhook.CertFile)
	}
	if cfg.Webhook.KeyFile != "/app/tls/tls.key" {
		t.Fatalf("unexpected default private key path %q", cfg.Webhook.KeyFile)
	}
	if cfg.Webhook.ServerName != "rainbond-gpu.rbd-plugins.svc" {
		t.Fatalf("unexpected default server name %q", cfg.Webhook.ServerName)
	}
}

func TestWebhookConfigReadsEnvironment(t *testing.T) {
	t.Setenv("WEBHOOK_HOST", "127.0.0.1")
	t.Setenv("WEBHOOK_PORT", "10443")
	t.Setenv("WEBHOOK_CERT_FILE", "/tmp/test.crt")
	t.Setenv("WEBHOOK_KEY_FILE", "/tmp/test.key")
	t.Setenv("WEBHOOK_SERVER_NAME", "gpu-webhook.example.svc")

	cfg := DefaultConfig()

	if cfg.Webhook.Host != "127.0.0.1" || cfg.Webhook.Port != 10443 {
		t.Fatalf("unexpected Webhook address %s:%d", cfg.Webhook.Host, cfg.Webhook.Port)
	}
	if cfg.Webhook.CertFile != "/tmp/test.crt" || cfg.Webhook.KeyFile != "/tmp/test.key" {
		t.Fatalf("unexpected Webhook TLS files: %#v", cfg.Webhook)
	}
	if cfg.Webhook.ServerName != "gpu-webhook.example.svc" {
		t.Fatalf("unexpected Webhook server name %q", cfg.Webhook.ServerName)
	}
}

func TestStrictlyValidatesWebhookConfiguration(t *testing.T) {
	tests := []struct {
		name   string
		port   string
		mutate func(*Config)
	}{
		{name: "invalid raw port", port: "not-a-port"},
		{name: "zero port", port: "0"},
		{name: "port above range", port: "65536"},
		{name: "empty host", port: "443", mutate: func(cfg *Config) { cfg.Webhook.Host = " " }},
		{name: "empty certificate path", port: "443", mutate: func(cfg *Config) { cfg.Webhook.CertFile = "" }},
		{name: "empty key path", port: "443", mutate: func(cfg *Config) { cfg.Webhook.KeyFile = " " }},
		{name: "empty server name", port: "443", mutate: func(cfg *Config) { cfg.Webhook.ServerName = "" }},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Setenv("WEBHOOK_PORT", test.port)
			cfg := DefaultConfig()
			if test.mutate != nil {
				test.mutate(cfg)
			}
			if err := cfg.Validate(); err == nil {
				t.Fatal("expected invalid Webhook configuration to fail validation")
			}
		})
	}
}

func TestAcceptsValidWebhookPortBoundaries(t *testing.T) {
	for _, port := range []string{"1", "65535"} {
		t.Run(port, func(t *testing.T) {
			t.Setenv("WEBHOOK_PORT", port)
			if err := DefaultConfig().Validate(); err != nil {
				t.Fatalf("expected port %s to pass validation: %v", port, err)
			}
		})
	}
}

func TestWebhookConfigurationIsMandatory(t *testing.T) {
	cfg := DefaultConfig()
	cfg.Webhook.CertFile = ""

	if err := cfg.Validate(); err == nil {
		t.Fatal("expected Webhook configuration to remain mandatory")
	}
}

func TestLoadStoresValidatedEnvironmentConfiguration(t *testing.T) {
	t.Setenv("WEBHOOK_PORT", "443")
	t.Setenv("RAINBOND_CONSOLE_URL", "http://console.internal:7070")

	cfg := Load()

	if Get() != cfg {
		t.Fatal("expected Load to store the global configuration")
	}
	if cfg.Webhook.Port != 443 {
		t.Fatalf("unexpected loaded configuration: %#v", cfg)
	}
	if cfg.Rainbond.ConsoleURL != "http://console.internal:7070" {
		t.Fatalf("unexpected Rainbond Console URL %q", cfg.Rainbond.ConsoleURL)
	}
}

func TestEnvironmentParsingUsesDefaultsForInvalidValues(t *testing.T) {
	t.Setenv("SERVER_PORT", "not-a-port")
	t.Setenv("MYSQL_PARSE_TIME", "not-a-boolean")

	cfg := DefaultConfig()

	if cfg.Server.Port != 8080 {
		t.Fatalf("expected invalid server port to use 8080, got %d", cfg.Server.Port)
	}
	if !cfg.Database.MySQL.ParseTime {
		t.Fatal("expected invalid parse_time to use the true default")
	}

	t.Setenv("SERVER_PORT", "18080")
	t.Setenv("MYSQL_PARSE_TIME", "false")
	cfg = DefaultConfig()
	if cfg.Server.Port != 18080 || cfg.Database.MySQL.ParseTime {
		t.Fatalf("expected valid environment values, got port=%d parse_time=%v", cfg.Server.Port, cfg.Database.MySQL.ParseTime)
	}
}
