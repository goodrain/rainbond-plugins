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
	if !defaultConfig.LoginCaptchaEnabled || !defaultConfig.FeatureSwitchEnabled {
		t.Fatalf("expected default config switches enabled, got %+v", defaultConfig)
	}

	updated := model.SecurityConfig{
		LoginCaptchaEnabled:    false,
		RegisterCaptchaEnabled: true,
		ResetCaptchaEnabled:    false,
		LoginLimitEnabled:      true,
		FeatureSwitchEnabled:   false,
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
