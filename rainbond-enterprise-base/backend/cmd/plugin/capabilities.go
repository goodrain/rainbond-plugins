package main

import (
	"os"
	"path/filepath"
)

type runtimeCapabilities struct {
	NodeImageCleanupProtocol    int `json:"node_image_cleanup_protocol"`
	Protocol                    int `json:"protocol"`
	CleanupInstallationProtocol int `json:"cleanup_installation_protocol"`
}

// Publication probes software capabilities before enabling the business module;
// it does not load credentials, connect to Kubernetes, or perform installation.
func pluginCapabilities(executorDirectory string) runtimeCapabilities {
	result := runtimeCapabilities{Protocol: 1}
	for _, name := range []string{"node-inventory", "node-cleanup"} {
		info, err := os.Stat(filepath.Join(executorDirectory, name))
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			return result
		}
	}
	result.CleanupInstallationProtocol = 1
	result.NodeImageCleanupProtocol = 1
	return result
}
