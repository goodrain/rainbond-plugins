package main

import (
	"context"
	"errors"
	"flag"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/httpapi"
	"github.com/goodrain/rainbond-vm/backend/internal/kube"
	"github.com/goodrain/rainbond-vm/backend/internal/provisioner"
	"github.com/goodrain/rainbond-vm/backend/internal/reconciler"
	"github.com/goodrain/rainbond-vm/backend/internal/service"
	"github.com/goodrain/rainbond-vm/backend/internal/watcher"
	"github.com/goodrain/rainbond-vm/backend/pkg/server"
	"github.com/sirupsen/logrus"
)

func main() {
	var (
		addr       = flag.String("addr", DefaultAddr, "HTTP listen address")
		kubeconfig = flag.String("kubeconfig", "", "Path to kubeconfig (uses in-cluster config if empty)")
		logLevel   = flag.String("log-level", "info", "Log level (debug, info, warn, error)")
	)
	flag.Parse()

	// Logger
	logger := logrus.New()
	level, err := logrus.ParseLevel(*logLevel)
	if err != nil {
		logger.WithError(err).Warn("Invalid log level, using info")
		level = logrus.InfoLevel
	}
	logger.SetLevel(level)
	logger.SetFormatter(&logrus.TextFormatter{FullTimestamp: true})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	restConfig, err := kube.NewRestConfig(*kubeconfig)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes config")
	}

	clients, err := kube.NewClients(restConfig)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes clients")
	}

	provisionerSvc := provisioner.New(clients.Dynamic, clients.Kube)
	statusSvc := service.NewInstallStatusService(clients.CRD, clients.Dynamic)
	kubeVirtConfigSvc := service.NewKubeVirtConfigService(clients.Dynamic)
	vmMonitorSvc := service.NewVMMonitorService(service.VMMonitorServiceConfig{
		Logger: logger,
	})
	apiHandler := httpapi.New(statusSvc, kubeVirtConfigSvc, vmMonitorSvc)
	crdWatcher := watcher.NewCRDWatcher(clients.CRD, provisionerSvc, logger)
	prometheusReconciler := reconciler.NewPrometheusConfigReconciler(reconciler.Config{
		KubeClient:           clients.Kube,
		InstallStatusGetter:  statusSvc,
		KubeVirtConfigGetter: kubeVirtConfigSvc,
		Logger:               logger,
	})
	registryDNSReconciler := reconciler.NewRegistryDNSReconciler(provisionerSvc, logger)

	go func() {
		if err := crdWatcher.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logger.WithError(err).Fatal("CRD watcher failed")
		}
	}()

	go func() {
		if err := prometheusReconciler.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logger.WithError(err).Fatal("Prometheus reconciler failed")
		}
	}()

	go func() {
		if err := registryDNSReconciler.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logger.WithError(err).Fatal("Registry DNS reconciler failed")
		}
	}()

	// HTTP server
	srv := server.New(server.Config{
		Addr:       *addr,
		APIHandler: apiHandler,
		Logger:     logger,
	})

	go func() {
		if err := srv.Start(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.WithError(err).Fatal("Server failed")
		}
	}()

	logger.WithFields(logrus.Fields{
		"addr":      *addr,
		"plugin_id": PluginID,
		"version":   Version,
	}).Info("Plugin started")

	// Graceful shutdown
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	logger.Info("Shutting down...")
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer shutdownCancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.WithError(err).Error("Shutdown error")
	}
	cancel()
	logger.Info("Plugin stopped")
}
