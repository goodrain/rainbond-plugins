package main

// Plugin configuration. Modify these values for your plugin.
const (
	// PluginID is the unique identifier for this plugin.
	// Must match the plugin_id in plugin_manifest.
	PluginID = "rainbond-vm"

	// DefaultAddr is the default HTTP listen address.
	DefaultAddr = ":8080"
)

var (
	// Version is injected at build time.
	Version = "dev"
)
