package reconciler

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/sirupsen/logrus"
)

func TestRegistryDNSReconcilerEnsuresDNSImmediately(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	provisioner := &stubRegistryDNSProvisioner{
		afterCall: cancel,
	}
	reconciler := NewRegistryDNSReconciler(provisioner, logrus.New())

	err := reconciler.Run(ctx)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context cancellation, got %v", err)
	}
	if provisioner.calls() != 1 {
		t.Fatalf("expected registry dns to be ensured once immediately, got %d", provisioner.calls())
	}
}

type stubRegistryDNSProvisioner struct {
	mu        sync.Mutex
	callCount int
	afterCall func()
}

func (s *stubRegistryDNSProvisioner) EnsureRegistryDNS(context.Context) error {
	s.mu.Lock()
	s.callCount++
	afterCall := s.afterCall
	s.mu.Unlock()

	if afterCall != nil {
		afterCall()
	}
	return nil
}

func (s *stubRegistryDNSProvisioner) calls() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.callCount
}
