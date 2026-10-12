package main

// Plugin configuration. Modify these values for your plugin.
const (
	// PluginID is the unique identifier for this plugin.
	// Must match the plugin_id in plugin_manifest.
	PluginID = "rainbond-observability"

	// DefaultAddr is the default HTTP listen address.
	DefaultAddr = ":8080"

	// LicenseNamespace is the namespace where the license ConfigMap is stored.
	LicenseNamespace = "rbd-system"

	// LicenseConfigMap is the ConfigMap name for license data.
	LicenseConfigMap = "rbd-license-info"

	// LicenseDataKey is the key in ConfigMap that stores the license JSON.
	LicenseDataKey = "license"

	// RecheckInterval is how often to re-verify the license (in minutes).
	RecheckInterval = 60

	// CollectorPath is the APISIX http-logger target path exposed by this plugin.
	CollectorPath = "/api/v1/collector/apisix/logs"

	// DefaultCollectorURI is the APISIX http-logger target URI for in-cluster access.
	DefaultCollectorURI = "http://rainbond-observability.rbd-system.svc:8080" + CollectorPath

	// DefaultCollectorServiceName is the plugin Service name used to discover the ClusterIP collector URI.
	DefaultCollectorServiceName = "rainbond-gateway-monitor"

	// DefaultHTTPLoggerGlobalRuleName is the ApisixGlobalRule managed by the plugin.
	DefaultHTTPLoggerGlobalRuleName = "rainbond-gateway-monitoring"

	// DefaultPrometheusURL is the Rainbond monitor endpoint used when no explicit Prometheus URL is configured.
	DefaultPrometheusURL = "http://rbd-monitor.rbd-system.svc.cluster.local:9999"

	// DefaultHTTPLoggerTimeout is the APISIX http-logger request timeout in seconds.
	DefaultHTTPLoggerTimeout = 3

	// DefaultHTTPLoggerBatchMaxSize limits each APISIX http-logger flush batch.
	DefaultHTTPLoggerBatchMaxSize = 100

	// DefaultHTTPLoggerInactiveTimeout flushes low traffic batches quickly.
	DefaultHTTPLoggerInactiveTimeout = 2

	// DefaultHTTPLoggerBufferDuration bounds how long APISIX can buffer log batches.
	DefaultHTTPLoggerBufferDuration = 10
)
