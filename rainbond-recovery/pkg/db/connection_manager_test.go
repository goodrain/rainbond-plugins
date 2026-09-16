package db

import "testing"

func TestExtractDBConfig_MySQLDSNWithAtInPassword(t *testing.T) {
	t.Parallel()

	config, err := ExtractDBConfig("nacos_user:Nacos@2026StrongPwd@tcp(prod-app-database.crq2yy6c4kol.ap-east-1.rds.amazonaws.com:3306)/region?charset=utf8mb4&parseTime=True&loc=Local")
	if err != nil {
		t.Fatalf("ExtractDBConfig returned error: %v", err)
	}

	if config.User != "nacos_user" {
		t.Fatalf("expected user nacos_user, got %q", config.User)
	}
	if config.Password != "Nacos@2026StrongPwd" {
		t.Fatalf("expected password to preserve @, got %q", config.Password)
	}
	if config.Host != "prod-app-database.crq2yy6c4kol.ap-east-1.rds.amazonaws.com" {
		t.Fatalf("unexpected host: %q", config.Host)
	}
	if config.Port != 3306 {
		t.Fatalf("unexpected port: %d", config.Port)
	}
	if config.Database != "region" {
		t.Fatalf("unexpected database: %q", config.Database)
	}
}
