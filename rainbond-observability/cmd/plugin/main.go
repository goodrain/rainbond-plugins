package main

import (
	"context"
	"embed"
	"flag"
	"net"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	promclient "github.com/goodrain/rainbond-plugin-template/pkg/clients/prometheus"
	"github.com/goodrain/rainbond-plugin-template/pkg/gateway"
	"github.com/goodrain/rainbond-plugin-template/pkg/jobs"
	"github.com/goodrain/rainbond-plugin-template/pkg/license"
	"github.com/goodrain/rainbond-plugin-template/pkg/repository"
	"github.com/goodrain/rainbond-plugin-template/pkg/server"
	"github.com/goodrain/rainbond-plugin-template/pkg/service"
	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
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

	// Kubernetes client
	var config *rest.Config
	if *kubeconfig != "" {
		config, err = clientcmd.BuildConfigFromFlags("", *kubeconfig)
	} else {
		config, err = rest.InClusterConfig()
	}
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes config")
	}

	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes client")
	}
	dynamicClient, err := dynamic.NewForConfig(config)
	if err != nil {
		logger.WithError(err).Fatal("Failed to create Kubernetes dynamic client")
	}

	// License checker
	checker := license.NewChecker(license.CheckerConfig{
		Clientset: clientset,
		PublicKey: rsaPublicKey,
		PluginID:  PluginID,
		Namespace: LicenseNamespace,
		ConfigMap: LicenseConfigMap,
		DataKey:   LicenseDataKey,
		Logger:    logger,
	})

	// Initial license check
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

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

	// Start periodic re-check
	checker.StartPeriodicCheck(ctx, time.Duration(RecheckInterval)*time.Minute)

	redisAddr := redisAddrFromEnv()
	logger.WithField("redis_addr", redisAddr).Info("resolved redis address")
	redisClient := repository.NewRedisClient(repository.RedisClientConfig{
		Addr:         redisAddr,
		Password:     os.Getenv("NM_REDIS_PASSWORD"),
		DB:           envInt("NM_REDIS_DB", 0),
		Timeout:      time.Duration(envInt("NM_REDIS_TIMEOUT_SECONDS", 3)) * time.Second,
		TLS:          envBool("NM_REDIS_TLS", false),
		PoolSize:     envInt("NM_REDIS_POOL_SIZE", 32),
		MinIdleConns: envInt("NM_REDIS_MIN_IDLE_CONNS", 4),
	})
	defer func() {
		if err := redisClient.Close(); err != nil {
			logger.WithError(err).Warn("close redis client")
		}
	}()
	redisStore := repository.NewRedisStore(redisClient)
	redisStore.SetLogger(logger)
	prometheusBaseURL := prometheusBaseURLFromEnv()
	logger.WithField("prometheus_url", prometheusBaseURL).Info("resolved prometheus url")
	prometheusClient := promclient.NewClient(promclient.Config{
		BaseURL: prometheusBaseURL,
		Timeout: time.Duration(envInt("NM_PROMETHEUS_TIMEOUT_SECONDS", 3)) * time.Second,
	})
	slaService := service.NewSLAService(service.SLAConfig{
		Prometheus: prometheusClient,
		Store:      redisStore,
		Target:     envFloat("NM_DEFAULT_SLA_TARGET", 0.99),
		Logger:     logger,
	})
	slaHealthChecker := service.NewSLAHealthChecker(redisStore, logger)
	slaHealthChecker.Start(ctx)
	overviewService := service.NewOverviewService(service.OverviewConfig{
		Prometheus:   prometheusClient,
		Store:        redisStore,
		NodeProvider: service.NewKubernetesNodeProvider(clientset),
		Logger:       logger,
	})
	collector := service.NewInternalRouteCollector(service.CollectorConfig{
		Store:           redisStore,
		Mapper:          redisStore,
		RouteGroupRules: redisStore,
		Logger:          logger,
		RouteGroups: service.NewRouteGroupResolver(service.RouteGroupConfig{
			MaxGroupsPerScope: envInt("NM_ROUTE_GROUP_LIMIT", 100),
			TemplateRules: []service.RouteGroupRule{
				{Prefix: "/api/user/setting/", Group: "/api/user/setting/*"},
				{Prefix: "/api/order/detail/", Group: "/api/order/detail/*"},
			},
		}),
	})
	snapshotGate := &jobs.SnapshotRunGate{}
	prioritySnapshotJob := jobs.SnapshotJob{
		Runner:   redisStore.RefreshPriorityRouteGroupSnapshots,
		Gate:     snapshotGate,
		Name:     "platform-team-5m",
		Interval: time.Duration(envInt("NM_SNAPSHOT_REFRESH_SECONDS", 5)) * time.Second,
		Timeout:  time.Duration(envInt("NM_SNAPSHOT_TIMEOUT_SECONDS", 15)) * time.Second,
		Logger:   logger,
	}
	prioritySnapshotJob.Start(ctx)
	backgroundSnapshotJob := jobs.SnapshotJob{
		Runner:   redisStore.RefreshBackgroundRouteGroupSnapshots,
		Gate:     snapshotGate,
		Name:     "all-scopes",
		Interval: time.Duration(envInt("NM_SNAPSHOT_BACKGROUND_REFRESH_SECONDS", 60)) * time.Second,
		Timeout:  time.Duration(envInt("NM_SNAPSHOT_BACKGROUND_TIMEOUT_SECONDS", 120)) * time.Second,
		Logger:   logger,
	}
	backgroundSnapshotJob.Start(ctx)

	routeClient := gateway.NewDynamicRouteClient(dynamicClient)
	collectorURI := collectorURIFromRuntime(ctx, clientset, logger)
	logger.WithField("collector_uri", collectorURI).Info("resolved apisix http-logger collector uri")
	httpLoggerConfig := gateway.HTTPLoggerConfig{
		URI:             collectorURI,
		Timeout:         envInt("NM_HTTP_LOGGER_TIMEOUT_SECONDS", DefaultHTTPLoggerTimeout),
		SSLVerify:       envBool("NM_HTTP_LOGGER_SSL_VERIFY", false),
		BatchMaxSize:    envInt("NM_HTTP_LOGGER_BATCH_MAX_SIZE", DefaultHTTPLoggerBatchMaxSize),
		InactiveTimeout: envInt("NM_HTTP_LOGGER_INACTIVE_TIMEOUT_SECONDS", DefaultHTTPLoggerInactiveTimeout),
		BufferDuration:  envInt("NM_HTTP_LOGGER_BUFFER_DURATION_SECONDS", DefaultHTTPLoggerBufferDuration),
		LogFormat:       gateway.DefaultHTTPLoggerLogFormat(),
	}
	httpLoggerMode := httpLoggerModeFromEnv(logger)
	httpLoggerSyncer := gateway.HTTPLoggerSyncer{
		Client:       routeClient,
		MappingStore: redisStore,
		Config:       httpLoggerConfig,
		MappingOnly:  httpLoggerMode != "route",
		Logger:       logger,
	}

	namespaces := splitCSV(os.Getenv("NM_APISIX_NAMESPACES"))
	syncInterval := time.Duration(envInt("NM_HTTP_LOGGER_SYNC_INTERVAL_SECONDS", 60)) * time.Second
	switch httpLoggerMode {
	case "global":
		globalRuleNamespace := httpLoggerGlobalRuleNamespaceFromEnv()
		globalRuleName := httpLoggerGlobalRuleNameFromEnv()
		logger.WithFields(logrus.Fields{
			"namespace":     globalRuleNamespace,
			"name":          globalRuleName,
			"collector_uri": collectorURI,
			"interval_s":    int(syncInterval.Seconds()),
		}).Info("Starting APISIX global http-logger rule reconcile job")
		globalRuleJob := &gateway.HTTPLoggerGlobalRuleJob{
			Client:    gateway.NewDynamicGlobalRuleClient(dynamicClient),
			Namespace: globalRuleNamespace,
			Name:      globalRuleName,
			Config:    httpLoggerConfig,
			Interval:  syncInterval,
			Logger:    logger,
		}
		globalRuleJob.Start(ctx)

		scanNamespaces := manualHTTPLoggerRouteScanNamespaces(namespaces)
		logger.WithFields(logrus.Fields{
			"namespaces":      strings.Join(scanNamespaces, ","),
			"all_namespaces":  len(scanNamespaces) == 1 && scanNamespaces[0] == metav1.NamespaceAll,
			"mapping_only":    true,
			"sync_interval_s": int(syncInterval.Seconds()),
		}).Info("Starting APISIX route mapping scan job")
		job := &gateway.HTTPLoggerAttachJob{
			Client:       routeClient,
			MappingStore: redisStore,
			Namespaces:   scanNamespaces,
			Config:       httpLoggerConfig,
			MappingOnly:  true,
			Interval:     syncInterval,
			Logger:       logger,
		}
		job.Start(ctx)
	case "manual":
		scanNamespaces := manualHTTPLoggerRouteScanNamespaces(namespaces)
		logger.WithFields(logrus.Fields{
			"namespaces":      strings.Join(scanNamespaces, ","),
			"all_namespaces":  len(scanNamespaces) == 1 && scanNamespaces[0] == metav1.NamespaceAll,
			"mapping_only":    true,
			"sync_interval_s": int(syncInterval.Seconds()),
		}).Info("Starting APISIX route mapping scan job")
		job := &gateway.HTTPLoggerAttachJob{
			Client:       routeClient,
			MappingStore: redisStore,
			Namespaces:   scanNamespaces,
			Config:       httpLoggerConfig,
			MappingOnly:  true,
			Interval:     syncInterval,
			Logger:       logger,
		}
		job.Start(ctx)
	case "route":
		if len(namespaces) > 0 {
			logger.WithField("namespaces", namespaces).Info("Starting APISIX route-level http-logger attach job")
			job := &gateway.HTTPLoggerAttachJob{
				Client:       routeClient,
				MappingStore: redisStore,
				Namespaces:   namespaces,
				Config:       httpLoggerConfig,
				Interval:     syncInterval,
				Logger:       logger,
			}
			job.Start(ctx)
		} else {
			logger.Info("route-level http-logger mode selected but NM_APISIX_NAMESPACES is empty; background attach job is disabled")
		}
	case "off":
		logger.Info("http-logger mode is off; background route mapping and route attach jobs are disabled")
	}

	grafanaBaseURL := grafanaBaseURLFromEnv()
	if grafanaBaseURL != "" {
		logger.WithField("grafana_base_url", grafanaBaseURL).Info("resolved grafana upstream")
	}

	// HTTP server
	srv := server.New(server.Config{
		Addr:             *addr,
		Checker:          checker,
		StaticFS:         staticFiles,
		Logger:           logger,
		Collector:        collector,
		QueryStore:       redisStore,
		SLAService:       slaService,
		OverviewService:  overviewService,
		ConfigStore:      redisStore,
		DefaultSLATarget: envFloat("NM_DEFAULT_SLA_TARGET", 0.99),
		HTTPLoggerSyncer: httpLoggerSyncer,
		HTTPLoggerMode:   httpLoggerMode,
		GrafanaBaseURL:   grafanaBaseURL,
	})

	go func() {
		if err := srv.Start(); err != nil {
			logger.WithError(err).Fatal("Server failed")
		}
	}()

	logger.WithFields(logrus.Fields{
		"addr":      *addr,
		"plugin_id": PluginID,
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

type runtimeNetworkInterface struct {
	Name  string
	Flags net.Flags
	Addrs []net.Addr
}

func collectorURIFromRuntime(ctx context.Context, client kubernetes.Interface, logger *logrus.Logger) string {
	if configured := strings.TrimSpace(os.Getenv("NM_HTTP_LOGGER_COLLECTOR_URI")); configured != "" {
		return configured
	}
	if uri := collectorURIFromServiceEnv(); uri != "" {
		return uri
	}
	for _, service := range collectorServiceCandidates() {
		if uri := collectorURIFromServiceClusterIP(ctx, client, service.namespace, service.name); uri != "" {
			if logger != nil {
				logger.WithFields(logrus.Fields{
					"service_namespace": service.namespace,
					"service_name":      service.name,
					"collector_uri":     uri,
				}).Info("resolved apisix http-logger collector uri from service cluster ip")
			}
			return uri
		}
	}
	if ip := podIPv4FromRuntime(); ip != "" {
		return collectorURIFromIP(ip)
	}
	return DefaultCollectorURI
}

func collectorURIFromIP(ip string) string {
	return "http://" + ip + ":8080" + CollectorPath
}

type collectorServiceRef struct {
	namespace string
	name      string
}

func collectorURIFromServiceClusterIP(ctx context.Context, client kubernetes.Interface, namespace, serviceName string) string {
	namespace = strings.TrimSpace(namespace)
	serviceName = strings.TrimSpace(serviceName)
	if client == nil || namespace == "" || serviceName == "" {
		return ""
	}
	service, err := client.CoreV1().Services(namespace).Get(ctx, serviceName, metav1.GetOptions{})
	if err != nil || service == nil {
		return ""
	}
	clusterIP := strings.TrimSpace(service.Spec.ClusterIP)
	if clusterIP == "" || strings.EqualFold(clusterIP, "None") {
		return ""
	}
	return collectorURIFromIP(clusterIP)
}

func collectorURIFromServiceEnv() string {
	for _, serviceName := range collectorServiceNameCandidates() {
		prefix := serviceEnvPrefix(serviceName)
		host := strings.TrimSpace(os.Getenv(prefix + "_SERVICE_HOST"))
		if host == "" {
			continue
		}
		return collectorURIFromIP(host)
	}
	return ""
}

func collectorServiceCandidates() []collectorServiceRef {
	namespaces := collectorServiceNamespaceCandidates()
	names := collectorServiceNameCandidates()
	seen := make(map[string]struct{}, len(namespaces)*len(names))
	result := make([]collectorServiceRef, 0, len(namespaces)*len(names))
	for _, namespace := range namespaces {
		for _, name := range names {
			key := namespace + "/" + name
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			result = append(result, collectorServiceRef{namespace: namespace, name: name})
		}
	}
	return result
}

func collectorServiceNamespaceCandidates() []string {
	return uniqueNonEmptyStrings(
		os.Getenv("NM_HTTP_LOGGER_COLLECTOR_SERVICE_NAMESPACE"),
		os.Getenv("POD_NAMESPACE"),
		serviceAccountNamespace(),
		"rbd-plugins",
		"rbd-system",
	)
}

func collectorServiceNameCandidates() []string {
	return uniqueNonEmptyStrings(
		os.Getenv("NM_HTTP_LOGGER_COLLECTOR_SERVICE_NAME"),
		os.Getenv("NM_PLUGIN_SERVICE_NAME"),
		DefaultCollectorServiceName,
		PluginID,
		"rainbond-gateway-monitoring",
	)
}

func serviceEnvPrefix(serviceName string) string {
	replacer := strings.NewReplacer("-", "_", ".", "_")
	return strings.ToUpper(replacer.Replace(strings.TrimSpace(serviceName)))
}

func serviceAccountNamespace() string {
	data, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/namespace")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func httpLoggerGlobalRuleNamespaceFromEnv() string {
	return firstNonEmpty(
		os.Getenv("NM_APISIX_GLOBAL_RULE_NAMESPACE"),
		os.Getenv("NM_HTTP_LOGGER_GLOBAL_RULE_NAMESPACE"),
		os.Getenv("POD_NAMESPACE"),
		serviceAccountNamespace(),
		"rbd-plugins",
	)
}

func httpLoggerGlobalRuleNameFromEnv() string {
	return firstNonEmpty(os.Getenv("NM_HTTP_LOGGER_GLOBAL_RULE_NAME"), DefaultHTTPLoggerGlobalRuleName)
}

func podIPv4FromRuntime() string {
	interfaces, err := runtimeNetworkInterfaces()
	if err != nil {
		return ""
	}
	return podIPv4FromInterfaces(interfaces)
}

func runtimeNetworkInterfaces() ([]runtimeNetworkInterface, error) {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, err
	}
	result := make([]runtimeNetworkInterface, 0, len(interfaces))
	for _, iface := range interfaces {
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		result = append(result, runtimeNetworkInterface{
			Name:  iface.Name,
			Flags: iface.Flags,
			Addrs: addrs,
		})
	}
	return result, nil
}

func podIPv4FromInterfaces(interfaces []runtimeNetworkInterface) string {
	for _, iface := range interfaces {
		if iface.Name == "eth0" {
			if ip := firstIPv4(iface.Addrs); ip != "" {
				return ip
			}
		}
	}
	for _, iface := range interfaces {
		if iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		if ip := firstIPv4(iface.Addrs); ip != "" {
			return ip
		}
	}
	return ""
}

func firstIPv4(addrs []net.Addr) string {
	for _, addr := range addrs {
		var ip net.IP
		switch value := addr.(type) {
		case *net.IPNet:
			ip = value.IP
		case *net.IPAddr:
			ip = value.IP
		default:
			continue
		}
		ipv4 := ip.To4()
		if ipv4 == nil || ipv4.IsLoopback() {
			continue
		}
		return ipv4.String()
	}
	return ""
}

func grafanaBaseURLFromEnv() string {
	if configured := strings.TrimSpace(os.Getenv("NM_GRAFANA_BASE_URL")); configured != "" {
		return configured
	}
	if uri := firstEnvValue("GRAFANA_URL", "GRAFANA_BASE_URL", "GF_SERVER_ROOT_URL"); uri != "" {
		return strings.TrimRight(uri, "/")
	}
	if uri := rainbondConnectionURL("GRAFANA", 3000); uri != "" {
		return uri
	}
	return ""
}

func prometheusBaseURLFromEnv() string {
	if configured := strings.TrimSpace(os.Getenv("NM_PROMETHEUS_URL")); configured != "" {
		return strings.TrimRight(configured, "/")
	}
	if uri := firstEnvValue("PROMETHEUS_URL", "PROMETHEUS_BASE_URL"); uri != "" {
		return strings.TrimRight(uri, "/")
	}
	return DefaultPrometheusURL
}

func redisAddrFromEnv() string {
	if addr := redisAddrFromHostPort(os.Getenv("NM_REDIS_HOST"), os.Getenv("NM_REDIS_PORT")); addr != "" {
		return addr
	}
	if configured := strings.TrimSpace(os.Getenv("NM_REDIS_ADDR")); configured != "" {
		return configured
	}
	if addr := redisAddrFromValue(firstEnvValue("REDIS_ADDR", "REDIS_ADDRESS", "REDIS_URL")); addr != "" {
		return addr
	}
	if addr := rainbondConnectionHostPort("REDIS", 6379); addr != "" {
		return addr
	}
	return "127.0.0.1:6379"
}

func redisAddrFromHostPort(host, port string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		return ""
	}
	port = strings.TrimSpace(port)
	if port == "" {
		port = "6379"
	}
	return host + ":" + port
}

func redisAddrFromValue(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if parsed, err := url.Parse(value); err == nil && parsed.Host != "" {
		return parsed.Host
	}
	if !strings.Contains(value, "/") {
		return value
	}
	return ""
}

func firstEnvValue(keys ...string) string {
	for _, key := range keys {
		if value := strings.TrimSpace(os.Getenv(key)); value != "" {
			return value
		}
	}
	return ""
}

func rainbondConnectionURL(nameHint string, preferredPort int) string {
	addr := rainbondConnectionHostPort(nameHint, preferredPort)
	if addr == "" {
		return ""
	}
	return "http://" + addr
}

func rainbondConnectionHostPort(nameHint string, preferredPort int) string {
	hint := strings.ToUpper(strings.TrimSpace(nameHint))
	type candidate struct {
		prefix string
		host   string
		port   string
		score  int
	}
	candidates := make([]candidate, 0)

	for _, entry := range os.Environ() {
		key, value, ok := strings.Cut(entry, "=")
		if !ok || !strings.HasSuffix(key, "_HOST") || strings.TrimSpace(value) == "" {
			continue
		}
		prefix := strings.TrimSuffix(key, "_HOST")
		port := strings.TrimSpace(os.Getenv(prefix + "_PORT"))
		if port == "" {
			continue
		}
		score := 0
		upperPrefix := strings.ToUpper(prefix)
		if upperPrefix == hint {
			score += 100
		}
		if strings.Contains(upperPrefix, hint) {
			score += 50
		}
		if preferredPort > 0 && port == strconv.Itoa(preferredPort) {
			score += 10
		}
		if score == 0 {
			continue
		}
		candidates = append(candidates, candidate{
			prefix: prefix,
			host:   strings.TrimSpace(value),
			port:   port,
			score:  score,
		})
	}
	if len(candidates) == 0 {
		return ""
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score == candidates[j].score {
			return candidates[i].prefix < candidates[j].prefix
		}
		return candidates[i].score > candidates[j].score
	})
	return candidates[0].host + ":" + candidates[0].port
}

func httpLoggerModeFromEnv(logger *logrus.Logger) string {
	mode := strings.ToLower(strings.TrimSpace(os.Getenv("NM_HTTP_LOGGER_MODE")))
	if mode == "" {
		mode = "global"
	}
	switch mode {
	case "global", "manual", "route", "off":
		return mode
	default:
		if logger != nil {
			logger.WithField("mode", mode).Warn("invalid NM_HTTP_LOGGER_MODE, using global")
		}
		return "global"
	}
}

func manualHTTPLoggerRouteScanNamespaces(namespaces []string) []string {
	if len(namespaces) > 0 {
		return namespaces
	}
	return []string{metav1.NamespaceAll}
}

func envInt(key string, fallback int) int {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func envBool(key string, fallback bool) bool {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(value)
	if err != nil {
		return fallback
	}
	return parsed
}

func envFloat(key string, fallback float64) float64 {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return fallback
	}
	return parsed
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func uniqueNonEmptyStrings(values ...string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" {
			continue
		}
		if _, ok := seen[trimmed]; ok {
			continue
		}
		seen[trimmed] = struct{}{}
		result = append(result, trimmed)
	}
	return result
}

func splitCSV(value string) []string {
	if value == "" {
		return nil
	}
	parts := strings.Split(value, ",")
	result := make([]string, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part != "" {
			result = append(result, part)
		}
	}
	return result
}
