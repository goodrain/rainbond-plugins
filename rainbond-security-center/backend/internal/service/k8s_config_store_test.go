package service

import (
	"context"
	"testing"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
	"k8s.io/client-go/kubernetes/fake"
)

func TestK8sSecurityConfigStoreReturnsDefaultAndPersistsUpdates(t *testing.T) {
	client := fake.NewSimpleClientset()
	store := NewK8sSecurityConfigStore(client, "rbd-plugins", "rainbond-security-center-config")

	defaultConfig, err := store.Get(context.Background())
	if err != nil {
		t.Fatalf("get default config: %v", err)
	}
	if defaultConfig.LoginCaptchaEnabled || defaultConfig.LoginLimitEnabled {
		t.Fatalf("expected default config switches disabled, got %+v", defaultConfig)
	}

	updated := model.SecurityConfig{
		LoginCaptchaEnabled: true,
		LoginLimitEnabled:   true,
	}
	saved, err := store.Update(context.Background(), updated)
	if err != nil {
		t.Fatalf("update config: %v", err)
	}
	if saved != updated {
		t.Fatalf("expected saved config to match update, got %+v", saved)
	}

	got, err := store.Get(context.Background())
	if err != nil {
		t.Fatalf("get updated config: %v", err)
	}
	if got != updated {
		t.Fatalf("expected persisted config, got %+v", got)
	}
}

func TestDecodeSecurityConfigIgnoresRemovedLegacySwitches(t *testing.T) {
	config, err := decodeSecurityConfig(`{
		"login_captcha_enabled": true,
		"register_captcha_enabled": true,
		"reset_captcha_enabled": true,
		"login_limit_enabled": false
	}`)
	if err != nil {
		t.Fatalf("decode legacy config: %v", err)
	}
	if !config.LoginCaptchaEnabled || config.LoginLimitEnabled {
		t.Fatalf("expected only supported switches to be decoded, got %+v", config)
	}
}
