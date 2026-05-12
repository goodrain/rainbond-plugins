package service

import (
	"context"
	"strings"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	"github.com/goodrain/rainbond-vm/backend/internal/model"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
)

var requiredFeatureGates = []string{"VMExport", "Snapshot", "HostDevices", "HotplugVolumes", "DeclarativeHotplugVolumes"}

// KubeVirtConfigService reads and updates controlled KubeVirt configuration.
type KubeVirtConfigService struct {
	dynamicClient dynamic.Interface
}

// NewKubeVirtConfigService creates a new KubeVirt config service.
func NewKubeVirtConfigService(dynamicClient dynamic.Interface) *KubeVirtConfigService {
	return &KubeVirtConfigService{dynamicClient: dynamicClient}
}

// Get returns the current controlled KubeVirt configuration and summary status.
func (s *KubeVirtConfigService) Get(ctx context.Context) (model.KubeVirtConfigResponse, error) {
	obj, err := s.getKubeVirt(ctx)
	if err != nil {
		if apierrors.IsNotFound(err) {
			return model.KubeVirtConfigResponse{}, nil
		}
		return model.KubeVirtConfigResponse{}, err
	}
	return decodeKubeVirtConfig(obj), nil
}

// Update writes only the controlled fields and preserves the rest of the object.
func (s *KubeVirtConfigService) Update(ctx context.Context, req model.UpdateKubeVirtConfigRequest) (model.KubeVirtConfigResponse, error) {
	obj, err := s.getKubeVirt(ctx)
	if err != nil {
		return model.KubeVirtConfigResponse{}, err
	}

	normalized := normalizeUpdate(req)
	if err := unstructured.SetNestedStringSlice(obj.Object, normalized.FeatureGates, "spec", "configuration", "developerConfiguration", "featureGates"); err != nil {
		return model.KubeVirtConfigResponse{}, err
	}
	if err := unstructured.SetNestedSlice(obj.Object, encodePCIHostDevices(normalized.PCIHostDevices), "spec", "configuration", "permittedHostDevices", "pciHostDevices"); err != nil {
		return model.KubeVirtConfigResponse{}, err
	}
	if err := unstructured.SetNestedSlice(obj.Object, encodeUSBHostDevices(normalized.USB), "spec", "configuration", "permittedHostDevices", "usb"); err != nil {
		return model.KubeVirtConfigResponse{}, err
	}

	updated, err := s.dynamicClient.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace).Update(ctx, obj, metav1.UpdateOptions{})
	if err != nil {
		return model.KubeVirtConfigResponse{}, err
	}

	return decodeKubeVirtConfig(updated), nil
}

func (s *KubeVirtConfigService) getKubeVirt(ctx context.Context) (*unstructured.Unstructured, error) {
	return s.dynamicClient.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace).Get(ctx, config.KubeVirtName, metav1.GetOptions{})
}

func decodeKubeVirtConfig(obj *unstructured.Unstructured) model.KubeVirtConfigResponse {
	resp := model.KubeVirtConfigResponse{
		KubeVirtExists: obj != nil,
		Conditions:     []model.KubeVirtCondition{},
		FeatureGates:   []string{},
		PCIHostDevices: []model.PCIHostDevice{},
		USB:            []model.USBHostDevice{},
	}
	if obj == nil {
		return resp
	}

	resp.Phase, _, _ = unstructured.NestedString(obj.Object, "status", "phase")
	resp.FeatureGates, _, _ = unstructured.NestedStringSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates")
	resp.FeatureGates = normalizeFeatureGates(resp.FeatureGates)
	resp.PCIHostDevices = decodePCIHostDevices(obj)
	resp.USB = decodeUSBHostDevices(obj)
	resp.Conditions = decodeConditions(obj)
	return resp
}

func decodeConditions(obj *unstructured.Unstructured) []model.KubeVirtCondition {
	items, found, err := unstructured.NestedSlice(obj.Object, "status", "conditions")
	if err != nil || !found {
		return []model.KubeVirtCondition{}
	}

	conditions := make([]model.KubeVirtCondition, 0, len(items))
	for _, item := range items {
		entry, ok := item.(map[string]any)
		if !ok {
			continue
		}
		conditions = append(conditions, model.KubeVirtCondition{
			Type:    stringValue(entry["type"]),
			Status:  stringValue(entry["status"]),
			Reason:  stringValue(entry["reason"]),
			Message: stringValue(entry["message"]),
		})
	}
	return conditions
}

func decodePCIHostDevices(obj *unstructured.Unstructured) []model.PCIHostDevice {
	items, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "permittedHostDevices", "pciHostDevices")
	if err != nil || !found {
		return []model.PCIHostDevice{}
	}

	result := make([]model.PCIHostDevice, 0, len(items))
	for _, item := range items {
		entry, ok := item.(map[string]any)
		if !ok {
			continue
		}
		result = append(result, model.PCIHostDevice{
			PCIVendorSelector: stringValue(entry["pciVendorSelector"]),
			ResourceName:      stringValue(entry["resourceName"]),
		})
	}
	return result
}

func decodeUSBHostDevices(obj *unstructured.Unstructured) []model.USBHostDevice {
	items, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "permittedHostDevices", "usb")
	if err != nil || !found {
		return []model.USBHostDevice{}
	}

	result := make([]model.USBHostDevice, 0, len(items))
	for _, item := range items {
		entry, ok := item.(map[string]any)
		if !ok {
			continue
		}

		selectorItems, _ := entry["selectors"].([]any)
		selectors := make([]model.USBSelector, 0, len(selectorItems))
		for _, selector := range selectorItems {
			selectorMap, ok := selector.(map[string]any)
			if !ok {
				continue
			}
			selectors = append(selectors, model.USBSelector{
				Vendor:  stringValue(selectorMap["vendor"]),
				Product: stringValue(selectorMap["product"]),
			})
		}

		result = append(result, model.USBHostDevice{
			ResourceName: stringValue(entry["resourceName"]),
			Selectors:    selectors,
		})
	}
	return result
}

func encodePCIHostDevices(items []model.PCIHostDevice) []any {
	result := make([]any, 0, len(items))
	for _, item := range items {
		result = append(result, map[string]any{
			"pciVendorSelector": item.PCIVendorSelector,
			"resourceName":      item.ResourceName,
		})
	}
	return result
}

func encodeUSBHostDevices(items []model.USBHostDevice) []any {
	result := make([]any, 0, len(items))
	for _, item := range items {
		selectors := make([]any, 0, len(item.Selectors))
		for _, selector := range item.Selectors {
			selectors = append(selectors, map[string]any{
				"vendor":  selector.Vendor,
				"product": selector.Product,
			})
		}
		result = append(result, map[string]any{
			"resourceName": item.ResourceName,
			"selectors":    selectors,
		})
	}
	return result
}

func normalizeUpdate(req model.UpdateKubeVirtConfigRequest) model.UpdateKubeVirtConfigRequest {
	return model.UpdateKubeVirtConfigRequest{
		FeatureGates:   normalizeFeatureGates(req.FeatureGates),
		PCIHostDevices: normalizePCIHostDevices(req.PCIHostDevices),
		USB:            normalizeUSBHostDevices(req.USB),
	}
}

func normalizeFeatureGates(featureGates []string) []string {
	result := make([]string, 0, len(requiredFeatureGates)+len(featureGates))
	seen := make(map[string]struct{}, len(requiredFeatureGates)+len(featureGates))
	for _, gate := range requiredFeatureGates {
		trimmed := strings.TrimSpace(gate)
		if trimmed == "" {
			continue
		}
		if _, exists := seen[trimmed]; exists {
			continue
		}
		seen[trimmed] = struct{}{}
		result = append(result, trimmed)
	}
	for _, gate := range featureGates {
		trimmed := strings.TrimSpace(gate)
		if trimmed == "" {
			continue
		}
		if _, exists := seen[trimmed]; exists {
			continue
		}
		seen[trimmed] = struct{}{}
		result = append(result, trimmed)
	}
	return result
}

func normalizePCIHostDevices(items []model.PCIHostDevice) []model.PCIHostDevice {
	result := make([]model.PCIHostDevice, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, item := range items {
		normalized := model.PCIHostDevice{
			PCIVendorSelector: strings.TrimSpace(item.PCIVendorSelector),
			ResourceName:      strings.TrimSpace(item.ResourceName),
		}
		if normalized.PCIVendorSelector == "" || normalized.ResourceName == "" {
			continue
		}
		key := normalized.PCIVendorSelector + "|" + normalized.ResourceName
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		result = append(result, normalized)
	}
	return result
}

func normalizeUSBHostDevices(items []model.USBHostDevice) []model.USBHostDevice {
	result := make([]model.USBHostDevice, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, item := range items {
		normalized := model.USBHostDevice{
			ResourceName: strings.TrimSpace(item.ResourceName),
			Selectors:    normalizeUSBSelectors(item.Selectors),
		}
		if normalized.ResourceName == "" || len(normalized.Selectors) == 0 {
			continue
		}
		keyBuilder := strings.Builder{}
		keyBuilder.WriteString(normalized.ResourceName)
		for _, selector := range normalized.Selectors {
			keyBuilder.WriteString("|")
			keyBuilder.WriteString(selector.Vendor)
			keyBuilder.WriteString(":")
			keyBuilder.WriteString(selector.Product)
		}
		key := keyBuilder.String()
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		result = append(result, normalized)
	}
	return result
}

func normalizeUSBSelectors(items []model.USBSelector) []model.USBSelector {
	result := make([]model.USBSelector, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	for _, item := range items {
		normalized := model.USBSelector{
			Vendor:  strings.TrimSpace(item.Vendor),
			Product: strings.TrimSpace(item.Product),
		}
		if normalized.Vendor == "" || normalized.Product == "" {
			continue
		}
		key := normalized.Vendor + "|" + normalized.Product
		if _, exists := seen[key]; exists {
			continue
		}
		seen[key] = struct{}{}
		result = append(result, normalized)
	}
	return result
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}
