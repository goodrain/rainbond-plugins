package main

// Plugin configuration. Modify these values for your plugin.
const (
	// PluginID is the unique identifier for this plugin.
	// Must match the plugin_id in plugin_manifest.
	PluginID = "rainbond-security-center"

	// EditionFree allows the plugin to run without license checks.
	EditionFree = "free"

	// EditionEnterprise enforces license checks before serving resources.
	EditionEnterprise = "enterprise"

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

var (
	// DefaultEdition is the edition used when no flag overrides it.
	DefaultEdition = EditionEnterprise

	// Version is injected at build time.
	Version = "dev"
)
