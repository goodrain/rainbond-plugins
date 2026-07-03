package service

import (
	"context"
	"sync"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
)

type SecurityConfigStore interface {
	Get(context.Context) (model.SecurityConfig, error)
	Update(context.Context, model.SecurityConfig) (model.SecurityConfig, error)
}

type MemorySecurityConfigStore struct {
	mu     sync.Mutex
	config model.SecurityConfig
}

func NewMemorySecurityConfigStore() *MemorySecurityConfigStore {
	return &MemorySecurityConfigStore{config: defaultSecurityConfig()}
}

func (s *MemorySecurityConfigStore) Get(ctx context.Context) (model.SecurityConfig, error) {
	select {
	case <-ctx.Done():
		return model.SecurityConfig{}, ctx.Err()
	default:
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.config, nil
}

func (s *MemorySecurityConfigStore) Update(ctx context.Context, config model.SecurityConfig) (model.SecurityConfig, error) {
	select {
	case <-ctx.Done():
		return model.SecurityConfig{}, ctx.Err()
	default:
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.config = config
	return s.config, nil
}

func defaultSecurityConfig() model.SecurityConfig {
	return model.SecurityConfig{
		LoginCaptchaEnabled:    true,
		RegisterCaptchaEnabled: true,
		ResetCaptchaEnabled:    true,
		LoginLimitEnabled:      true,
		FeatureSwitchEnabled:   true,
	}
}
