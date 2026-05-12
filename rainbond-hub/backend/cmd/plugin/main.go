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

	"github.com/goodrain/rainbond-hub/backend/internal/clusterconfig"
	"github.com/goodrain/rainbond-hub/backend/internal/httpapi"
	"github.com/goodrain/rainbond-hub/backend/internal/kube"
	"github.com/goodrain/rainbond-hub/backend/internal/registry"
	"github.com/goodrain/rainbond-hub/backend/internal/service"
	"github.com/goodrain/rainbond-hub/backend/pkg/server"
	"github.com/sirupsen/logrus"
)

func main() {
	var (
		addr       = flag.String("addr", DefaultAddr, "HTTP listen address")
		kubeconfig = flag.String("kubeconfig", "", "Path to kubeconfig (uses in-cluster config if empty)")
		logLevel   = flag.String("log-level", "info", "Log level (debug, info, warn, error)")
	)
	flag.Parse()

	logger := logrus.New()
	level, err := logrus.ParseLevel(*logLevel)
	if err != nil {
		logger.WithError(err).Warn("invalid log level, using info")
		level = logrus.InfoLevel
	}
	logger.SetLevel(level)
	logger.SetFormatter(&logrus.TextFormatter{FullTimestamp: true})

	restConfig, err := kube.NewRestConfig(*kubeconfig)
	if err != nil {
		logger.WithError(err).Fatal("failed to create kubernetes config")
	}

	clients, err := kube.NewClients(restConfig)
	if err != nil {
		logger.WithError(err).Fatal("failed to create kubernetes clients")
	}

	imageHubService, err := service.NewImageHubService(
		clusterconfig.NewService(clients.Dynamic),
		registry.NewClient(registry.Config{Logger: logger}),
	)
	if err != nil {
		logger.WithError(err).Fatal("failed to initialize image hub service")
	}

	apiHandler := httpapi.New(imageHubService)
	srv := server.New(server.Config{
		Addr:       *addr,
		APIHandler: apiHandler,
		Logger:     logger,
	})

	go func() {
		if err := srv.Start(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.WithError(err).Fatal("server failed")
		}
	}()

	logger.WithFields(logrus.Fields{
		"addr":      *addr,
		"plugin_id": PluginID,
		"version":   Version,
	}).Info("plugin started")

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.WithError(err).Error("shutdown error")
	}
}
