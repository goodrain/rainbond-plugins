package model

// KubeVirtCondition is the API-facing subset of the KubeVirt status condition.
type KubeVirtCondition struct {
	Type    string `json:"type"`
	Status  string `json:"status"`
	Reason  string `json:"reason,omitempty"`
	Message string `json:"message,omitempty"`
}

// PCIHostDevice represents one permitted PCI host device entry.
type PCIHostDevice struct {
	PCIVendorSelector string `json:"pciVendorSelector"`
	ResourceName      string `json:"resourceName"`
}

// USBSelector represents one USB selector entry.
type USBSelector struct {
	Vendor  string `json:"vendor"`
	Product string `json:"product"`
}

// USBHostDevice represents one permitted USB host device entry.
type USBHostDevice struct {
	ResourceName string        `json:"resourceName"`
	Selectors    []USBSelector `json:"selectors"`
}

// KubeVirtConfigResponse is returned by the configuration query/update API.
type KubeVirtConfigResponse struct {
	KubeVirtExists bool                `json:"kubevirtExists"`
	Phase          string              `json:"phase,omitempty"`
	Conditions     []KubeVirtCondition `json:"conditions"`
	FeatureGates   []string            `json:"featureGates"`
	PCIHostDevices []PCIHostDevice     `json:"pciHostDevices"`
	USB            []USBHostDevice     `json:"usb"`
}

// UpdateKubeVirtConfigRequest contains the controlled configuration fields.
type UpdateKubeVirtConfigRequest struct {
	FeatureGates   []string        `json:"featureGates"`
	PCIHostDevices []PCIHostDevice `json:"pciHostDevices"`
	USB            []USBHostDevice `json:"usb"`
}

// InstallStatusResponse reports whether the required CRDs and CRs exist.
type InstallStatusResponse struct {
	KubeVirtCRDReady bool `json:"kubevirtCRDReady"`
	KubeVirtCRExists bool `json:"kubevirtCRExists"`
	CDICRDReady      bool `json:"cdiCRDReady"`
	CDICRExists      bool `json:"cdiCRExists"`
}
