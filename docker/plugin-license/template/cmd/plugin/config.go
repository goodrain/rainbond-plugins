package main

// PluginID is the unique identifier for this plugin.
// Must match the plugin_id in plugin_manifest. It can be set at build time:
//
//	go build -ldflags "-X main.PluginID=rainbond-enterprise-logs" ./cmd/plugin
var PluginID = "rainbond-plugin-template"

// DefaultBackendURL is the optional fixed API upstream supplied by the frontend catalog.
var DefaultBackendURL = ""

// Plugin configuration. Modify these values for your plugin.
const (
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
)
