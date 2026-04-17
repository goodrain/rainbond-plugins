package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/httpapi"
	"github.com/goodrain/rainbond-vm/backend/internal/kube"
	"github.com/goodrain/rainbond-vm/backend/internal/provisioner"
	"github.com/goodrain/rainbond-vm/backend/internal/service"
	"github.com/goodrain/rainbond-vm/backend/internal/watcher"
	"github.com/goodrain/rainbond-vm/backend/pkg/accessgate"
	"github.com/goodrain/rainbond-vm/backend/pkg/license"
	"github.com/goodrain/rainbond-vm/backend/pkg/server"
	"github.com/sirupsen/logrus"
)

//go:embed static/*
var staticFiles embed.FS

var (
	// DefaultPublicKeyPEM can be embedded at build time via ldflags:
	//   go build -ldflags "-X main.DefaultPublicKeyPEM=$(cat public.pem)"
	DefaultPublicKeyPEM = ""
)

func main() {
	var (
		addr         = flag.String("addr", DefaultAddr, "HTTP listen address")
		edition      = flag.String("edition", DefaultEdition, "Plugin edition (free, enterprise)")
		kubeconfig   = flag.String("kubeconfig", "", "Path to kubeconfig (uses in-cluster config if empty)")
		publicKeyPEM = flag.String("public-key", "", "Path to RSA public key PEM file")
		logLevel     = flag.String("log-level", "info", "Log level (debug, info, warn, error)")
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

	selectedEdition, err := normalizeEdition(*edition)
	if err != nil {
		logger.WithError(err).Fatal("Invalid edition")
	}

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

	var gate accessgate.Gate
	switch selectedEdition {
	case EditionFree:
		gate = accessgate.NewFree()
		logger.WithField("edition", selectedEdition).Info("Free edition enabled, skipping license checks")
	case EditionEnterprise:
		// Load RSA public key
		var publicKeyData []byte
		if *publicKeyPEM != "" {
			publicKeyData, err = os.ReadFile(*publicKeyPEM)
			if err != nil {
				logger.WithError(err).Fatal("Failed to read public key file")
			}
		} else if DefaultPublicKeyPEM != "" {
			publicKeyData = []byte(DefaultPublicKeyPEM)
		} else {
			logger.Fatal("Public key is required. Use -public-key flag or embed at build time with -ldflags")
		}

		rsaPublicKey, err := license.DecodePublicKeyFromPEM(publicKeyData)
		if err != nil {
			logger.WithError(err).Fatal("Failed to decode public key")
		}

		checker := license.NewChecker(license.CheckerConfig{
			Clientset: clients.Kubernetes,
			PublicKey: rsaPublicKey,
			PluginID:  PluginID,
			Namespace: LicenseNamespace,
			ConfigMap: LicenseConfigMap,
			DataKey:   LicenseDataKey,
			Logger:    logger,
		})

		result := checker.Check(ctx)
		if !result.Valid {
			logger.WithField("reason", result.Message).Warn("License check failed at startup, plugin will serve 403 until licensed")
		} else {
			logger.WithFields(logrus.Fields{
				"company": result.Token.Company,
				"tier":    result.Token.Tier,
				"expire":  time.Unix(result.Token.ExpireAt, 0).Format(time.RFC3339),
			}).Info("License verified")
		}

		checker.StartPeriodicCheck(ctx, time.Duration(RecheckInterval)*time.Minute)
		gate = checker
	default:
		logger.WithField("edition", selectedEdition).Fatal("Unsupported edition")
	}

	provisionerSvc := provisioner.New(clients.Dynamic)
	statusSvc := service.NewInstallStatusService(clients.CRD, clients.Dynamic)
	kubeVirtConfigSvc := service.NewKubeVirtConfigService(clients.Dynamic)
	apiHandler := httpapi.New(statusSvc, kubeVirtConfigSvc)
	crdWatcher := watcher.NewCRDWatcher(clients.CRD, provisionerSvc, logger)

	go func() {
		if err := crdWatcher.Run(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logger.WithError(err).Fatal("CRD watcher failed")
		}
	}()

	// HTTP server
	srv := server.New(server.Config{
		Addr:       *addr,
		Gate:       gate,
		StaticFS:   staticFiles,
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
		"edition":   selectedEdition,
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

func normalizeEdition(value string) (string, error) {
	edition := strings.ToLower(strings.TrimSpace(value))
	if edition == "" {
		edition = strings.ToLower(strings.TrimSpace(DefaultEdition))
	}

	switch edition {
	case EditionFree, EditionEnterprise:
		return edition, nil
	default:
		return "", fmt.Errorf("unsupported edition %q", value)
	}
}
