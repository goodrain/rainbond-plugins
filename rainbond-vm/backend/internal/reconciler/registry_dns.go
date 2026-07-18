package reconciler

import (
	"context"
	"time"

	"github.com/sirupsen/logrus"
)

const defaultRegistryDNSSyncInterval = 30 * time.Second

type registryDNSProvisioner interface {
	EnsureRegistryDNS(context.Context) error
}

// RegistryDNSReconciler keeps Rainbond registry DNS entries available for CDI importer pods.
type RegistryDNSReconciler struct {
	provisioner  registryDNSProvisioner
	logger       *logrus.Logger
	syncInterval time.Duration
}

// NewRegistryDNSReconciler creates a reconciler for CoreDNS registry host entries.
func NewRegistryDNSReconciler(provisioner registryDNSProvisioner, logger *logrus.Logger) *RegistryDNSReconciler {
	if logger == nil {
		logger = logrus.New()
	}
	return &RegistryDNSReconciler{
		provisioner:  provisioner,
		logger:       logger,
		syncInterval: defaultRegistryDNSSyncInterval,
	}
}

// Run periodically syncs the CoreDNS registry entries until the context is canceled.
func (r *RegistryDNSReconciler) Run(ctx context.Context) error {
	if r == nil || r.provisioner == nil {
		<-ctx.Done()
		return ctx.Err()
	}

	if err := r.provisioner.EnsureRegistryDNS(ctx); err != nil {
		r.logger.WithError(err).Warn("Failed to reconcile Rainbond registry DNS")
	}

	ticker := time.NewTicker(r.syncInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			if err := r.provisioner.EnsureRegistryDNS(ctx); err != nil {
				r.logger.WithError(err).Warn("Failed to reconcile Rainbond registry DNS")
			}
		}
	}
}
