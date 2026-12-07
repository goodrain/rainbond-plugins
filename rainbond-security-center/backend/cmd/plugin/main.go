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

	"github.com/goodrain/rainbond-security-center/backend/internal/database"
	"github.com/goodrain/rainbond-security-center/backend/internal/httpapi"
	"github.com/goodrain/rainbond-security-center/backend/internal/service"
	"github.com/goodrain/rainbond-security-center/backend/pkg/accessgate"
	"github.com/goodrain/rainbond-security-center/backend/pkg/license"
	"github.com/goodrain/rainbond-security-center/backend/pkg/server"
	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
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

	kubeConfig, err := buildKubeConfig(*kubeconfig)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes config")
	}

	clientset, err := kubernetes.NewForConfig(kubeConfig)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes client")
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
			Clientset: clientset,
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

	dynamicClient, err := dynamic.NewForConfig(kubeConfig)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes dynamic client")
	}

	// HTTP server
	pluginNamespace := resolvePluginNamespace("/var/run/secrets/kubernetes.io/serviceaccount/namespace")
	historyStore := service.NewK8sScanHistoryStore(
		clientset,
		pluginNamespace,
		fallbackEnv("SCAN_HISTORY_CONFIGMAP", "rainbond-security-center-history"),
		20,
	)
	configStore := service.NewK8sSecurityConfigStore(
		clientset,
		pluginNamespace,
		fallbackEnv("SECURITY_CONFIG_CONFIGMAP", "rainbond-security-center-config"),
	)
	installation, installationErr := database.LoadInstallation(ctx, clientset, pluginNamespace, os.Getenv)
	if installationErr != nil {
		logger.WithError(installationErr).Warn("Database installation configuration unavailable; updates stay disabled")
	}
	if installation.ServerURL == "" {
		installation.ServerURL = fallbackEnv("TRIVY_SERVER_URL", fmt.Sprintf("http://trivy-service.%s:4954", pluginNamespace))
	}
	var databaseManager *database.Manager
	var databaseRegistry http.Handler
	if directory := strings.TrimSpace(os.Getenv("DATABASE_UPDATE_DIR")); directory != "" && installationErr == nil {
		activator := database.NewKubeActivator(clientset, installation.TrivyNamespace, installation.RegistryHost, installation.ServerURL, directory)
		activator.ResolveRegistryHost = func(ctx context.Context) (string, error) {
			if installation.RegistryHost != "" {
				return installation.RegistryHost, nil
			}
			plugin, err := dynamicClient.Resource(schema.GroupVersionResource{Group: "rainbond.io", Version: "v1alpha1", Resource: "rbdplugins"}).Get(ctx, PluginID, metav1.GetOptions{})
			if err != nil {
				return "", errors.New("无法自动定位本插件服务，请检查插件注册信息与读取权限")
			}
			backend, found, err := unstructured.NestedString(plugin.Object, "spec", "backend_service")
			if err != nil || !found || strings.TrimSpace(backend) == "" {
				return "", errors.New("本插件尚未注册后端服务地址")
			}
			return database.BackendRegistryHost(backend)
		}
		databaseManager, err = database.NewManager(directory, activator)
		if err != nil {
			logger.WithError(err).Fatal("Failed to open database update storage")
		}
		defer databaseManager.Close()
		databaseManager.SetDownloadURL(installation.DownloadURL)
		databaseRegistry = databaseManager.RegistryHandler()
		if err = databaseManager.StartRecovery(activator); err != nil {
			logger.WithError(err).Error("Database update recovery needs attention")
		}
	}
	apiHandler := httpapi.New(service.NewTrivySecurityService(dynamicClient, service.TrivyServiceOptions{
		DatabaseStatusReader: service.NewTrivyDatabaseStatusReader(installation.ServerURL),
		RegionName:           os.Getenv("REGION_NAME"),
		HistoryStore:         historyStore,
		ConfigStore:          configStore,
		NetworkPolicyEnabled: optionalBoolEnv("NETWORK_POLICY_ENABLED"),
	}), httpapi.NewDatabaseUpdateHandler(databaseManager, installation.ConsoleURL, installation.EnterpriseID, func() string {
		if scoped, ok := gate.(interface{ VerifiedEnterpriseID() string }); ok {
			return scoped.VerifiedEnterpriseID()
		}
		return ""
	}))
	srv := server.New(server.Config{
		Addr:             *addr,
		Gate:             gate,
		StaticFS:         staticFiles,
		APIHandler:       apiHandler,
		DatabaseRegistry: databaseRegistry,
		Logger:           logger,
	})

	go func() {
		if err := srv.Start(); err != nil {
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

func buildKubeConfig(kubeconfig string) (*rest.Config, error) {
	if kubeconfig != "" {
		return clientcmd.BuildConfigFromFlags("", kubeconfig)
	}
	return rest.InClusterConfig()
}

func fallbackEnv(key, value string) string {
	if envValue := strings.TrimSpace(os.Getenv(key)); envValue != "" {
		return envValue
	}
	return value
}

func optionalBoolEnv(key string) *bool {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if raw == "" {
		return nil
	}
	enabled := raw == "1" || raw == "true" || raw == "yes" || raw == "on" || raw == "enabled"
	return &enabled
}

func resolvePluginNamespace(namespaceFile string) string {
	if namespace := strings.TrimSpace(os.Getenv("POD_NAMESPACE")); namespace != "" {
		return namespace
	}
	if data, err := os.ReadFile(namespaceFile); err == nil {
		if namespace := strings.TrimSpace(string(data)); namespace != "" {
			return namespace
		}
	}
	return "rbd-plugins"
}
