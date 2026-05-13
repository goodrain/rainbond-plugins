package config

import "k8s.io/apimachinery/pkg/runtime/schema"

const (
	PluginNamespace = "rbd-plugins"

	KubeVirtCRDName = "kubevirts.kubevirt.io"
	KubeVirtName    = "kubevirt"

	CDICRDName = "cdis.cdi.kubevirt.io"
	CDIName    = "cdi"

	PrometheusNamespace     = "rbd-system"
	PrometheusConfigMapName = "prometheus-config"
	PrometheusPodSelector   = "name=rbd-monitor"

	KubeVirtDefaultWorkloadUpdateMethod = "LiveMigrate"
	KubeVirtDefaultVMRolloutStrategy    = "LiveUpdate"
	KubeVirtDefaultMaxHotplugRatio      = int64(4)
)

var (
	RequiredKubeVirtFeatureGates = []string{
		"VMExport",
		"Snapshot",
		"HostDevices",
		"HotplugVolumes",
		"DeclarativeHotplugVolumes",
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
)
