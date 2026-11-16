package config

import (
	"strings"

	"k8s.io/apimachinery/pkg/runtime/schema"
)

const (
	PluginNamespace = "rbd-plugins"

	KubeVirtCRDName = "kubevirts.kubevirt.io"
	KubeVirtName    = "kubevirt"

	CDICRDName = "cdis.cdi.kubevirt.io"
	CDIName    = "cdi"

	CDIDefaultInsecureRegistry = "goodrain.me"
	CDIPodCPURequest           = "4"
	CDIPodMemoryRequest        = "4Gi"
	CDIPodCPULimit             = "4"
	CDIPodMemoryLimit          = "4Gi"

	RainbondSystemNamespace    = "rbd-system"
	RainbondClusterName        = "rainbondcluster"
	RegistryGatewayPodSelector = "name=rbd-gateway"

	CoreDNSNamespace     = "kube-system"
	CoreDNSConfigMapName = "coredns"
	CoreDNSCorefileKey   = "Corefile"

	// RegistryDNSModeAnnotation opts a custom image registry into gateway-backed DNS.
	// Without it, custom registries retain their upstream DNS records.
	RegistryDNSModeAnnotation = "rainbond.io/vm-registry-dns-mode"
	RegistryDNSModeGateway     = "gateway"

	KubeVirtDefaultWorkloadUpdateMethod = "LiveMigrate"
	KubeVirtDefaultVMRolloutStrategy    = "LiveUpdate"
	KubeVirtDefaultMaxHotplugRatio      = int64(4)
	KubeVirtVMExportSupportType         = "vmexport"
	KubeVirtVMExportCPURequest          = "500m"
	KubeVirtVMExportMemoryRequest       = "512Mi"
	KubeVirtVMExportCPULimit            = "4"
	KubeVirtVMExportMemoryLimit         = "4Gi"
)

var (
	RequiredKubeVirtFeatureGates = []string{
		"VMExport",
		"Snapshot",
		"HostDevices",
		"DeclarativeHotplugVolumes",
		"ExpandDisks",
	}

	DeprecatedKubeVirtFeatureGates = []string{
		"HotplugVolumes",
	}

	KubeVirtGVR = schema.GroupVersionResource{
		Group:    "kubevirt.io",
		Version:  "v1",
		Resource: "kubevirts",
	}

	CDIGVR = schema.GroupVersionResource{
		Group:    "cdi.kubevirt.io",
		Version:  "v1beta1",
		Resource: "cdis",
	}

	RainbondClusterGVR = schema.GroupVersionResource{
		Group:    "rainbond.io",
		Version:  "v1alpha1",
		Resource: "rainbondclusters",
	}
)

// IsDeprecatedKubeVirtFeatureGate reports whether a feature gate should no longer
// be managed by the plugin.
func IsDeprecatedKubeVirtFeatureGate(gate string) bool {
	trimmed := strings.TrimSpace(gate)
	if trimmed == "" {
		return false
	}
	for _, deprecated := range DeprecatedKubeVirtFeatureGates {
		if trimmed == deprecated {
			return true
		}
	}
	return false
}
