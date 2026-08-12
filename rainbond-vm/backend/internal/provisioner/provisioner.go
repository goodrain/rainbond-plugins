package provisioner

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"reflect"
	"strings"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
)

// Provisioner bootstraps cluster-scoped KubeVirt resources once their CRDs exist.
type Provisioner struct {
	dynamicClient dynamic.Interface
	kubeClient    kubernetes.Interface
}

type registryImportSettings struct {
	insecureRegistry string
	dnsHostname      string
	gatewayIPs       []string
	useGatewayDNS    bool
}

var coreDNSConfigMapCandidates = []string{
	config.CoreDNSConfigMapName,
	"rke2-coredns-rke2-coredns",
}

// New creates a provisioner backed by a Kubernetes dynamic client.
func New(dynamicClient dynamic.Interface, kubeClients ...kubernetes.Interface) *Provisioner {
	var kubeClient kubernetes.Interface
	if len(kubeClients) > 0 {
		kubeClient = kubeClients[0]
	}
	return &Provisioner{dynamicClient: dynamicClient, kubeClient: kubeClient}
}

// EnsureKubeVirt creates the base KubeVirt CR when missing and reconciles managed defaults when it already exists.
func (p *Provisioner) EnsureKubeVirt(ctx context.Context) error {
	if p == nil || p.dynamicClient == nil {
		return errors.New("dynamic client is required")
	}

	resource := p.dynamicClient.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace)
	obj, err := resource.Get(ctx, config.KubeVirtName, metav1.GetOptions{})
	if err == nil {
		changed, err := reconcileKubeVirtDefaults(obj)
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		_, err = resource.Update(ctx, obj, metav1.UpdateOptions{})
		return err
	} else if !apierrors.IsNotFound(err) {
		return err
	}

	_, err = resource.Create(ctx, baseKubeVirt(), metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

// EnsureCDI creates the base CDI CR if it does not exist yet.
func (p *Provisioner) EnsureCDI(ctx context.Context) error {
	if p == nil || p.dynamicClient == nil {
		return errors.New("dynamic client is required")
	}
	registrySettings, err := p.registryImportSettings(ctx)
	if err != nil {
		return err
	}

	resource := p.dynamicClient.Resource(config.CDIGVR)
	obj, err := resource.Get(ctx, config.CDIName, metav1.GetOptions{})
	if err == nil {
		changed, err := reconcileCDIDefaults(obj, registrySettings.insecureRegistry)
		if err != nil {
			return err
		}
		if changed {
			if _, err = resource.Update(ctx, obj, metav1.UpdateOptions{}); err != nil {
				return err
			}
		}
		return p.EnsureRegistryDNS(ctx)
	} else if !apierrors.IsNotFound(err) {
		return err
	}

	_, err = resource.Create(ctx, baseCDI(registrySettings.insecureRegistry), metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return p.EnsureRegistryDNS(ctx)
	}
	if err != nil {
		return err
	}
	return p.EnsureRegistryDNS(ctx)
}

// EnsureRegistryDNS maps only gateway-backed registries to gateway ingress addresses in CoreDNS.
// Custom image registries keep their upstream DNS records unless explicitly opted in through
// the RainbondCluster annotation rainbond.io/vm-registry-dns-mode=gateway.
func (p *Provisioner) EnsureRegistryDNS(ctx context.Context) error {
	if p == nil || p.kubeClient == nil {
		return nil
	}

	registrySettings, err := p.registryImportSettings(ctx)
	if err != nil {
		return err
	}
	configMap, err := p.coreDNSConfigMap(ctx)
	if err != nil {
		return err
	}

	current := configMap.Data[config.CoreDNSCorefileKey]
	desired := removeManagedRegistryDNSBlock(current)
	if registrySettings.useGatewayDNS {
		gatewayIPs := registrySettings.gatewayIPs
		if len(gatewayIPs) == 0 {
			gatewayIPs, err = p.registryGatewayHostIPs(ctx)
			if err != nil {
				return err
			}
		}
		desired = upsertCoreDNSRegistryHosts(desired, gatewayIPs, []string{registrySettings.dnsHostname})
	}
	if desired == current {
		return nil
	}

	if configMap.Data == nil {
		configMap.Data = map[string]string{}
	}
	configMap.Data[config.CoreDNSCorefileKey] = desired
	_, err = p.kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Update(ctx, configMap, metav1.UpdateOptions{})
	return err
}

func (p *Provisioner) coreDNSConfigMap(ctx context.Context) (*corev1.ConfigMap, error) {
	var defaultErr error
	for index, name := range coreDNSConfigMapCandidates {
		configMap, err := p.kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Get(ctx, name, metav1.GetOptions{})
		if err == nil {
			if index == 0 || configMap.Data[config.CoreDNSCorefileKey] != "" {
				return configMap, nil
			}
			continue
		}
		if index == 0 {
			defaultErr = err
		}
		if !apierrors.IsNotFound(err) {
			return nil, err
		}
	}

	configMaps, err := p.kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	for i := range configMaps.Items {
		item := &configMaps.Items[i]
		if _, found := item.Data[config.CoreDNSCorefileKey]; !found {
			continue
		}
		if strings.Contains(strings.ToLower(item.Name), "coredns") {
			return item, nil
		}
	}

	for i := range configMaps.Items {
		item := &configMaps.Items[i]
		if _, found := item.Data[config.CoreDNSCorefileKey]; found {
			return item, nil
		}
	}

	return nil, defaultErr
}

func (p *Provisioner) registryImportSettings(ctx context.Context) (registryImportSettings, error) {
	settings := registryImportSettings{
		insecureRegistry: config.CDIDefaultInsecureRegistry,
		dnsHostname:      registryDNSHostname(config.CDIDefaultInsecureRegistry),
		useGatewayDNS:    true,
	}
	if p == nil || p.dynamicClient == nil {
		return settings, nil
	}

	obj, err := p.dynamicClient.Resource(config.RainbondClusterGVR).Namespace(rainbondSystemNamespace()).Get(ctx, config.RainbondClusterName, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			return settings, nil
		}
		return settings, err
	}

	if domain, found, err := unstructured.NestedString(obj.Object, "spec", "imageHub", "domain"); err != nil {
		return settings, err
	} else if found {
		if normalized := normalizeRegistryDomain(domain); normalized != "" {
			settings.insecureRegistry = normalized
			settings.dnsHostname = registryDNSHostname(normalized)
			settings.useGatewayDNS = settings.dnsHostname == registryDNSHostname(config.CDIDefaultInsecureRegistry)
		}
	}
	if obj.GetAnnotations()[config.RegistryDNSModeAnnotation] == config.RegistryDNSModeGateway {
		settings.useGatewayDNS = true
	}

	gatewayIPs, err := rainbondClusterGatewayIPs(obj)
	if err != nil {
		return settings, err
	}
	settings.gatewayIPs = gatewayIPs
	return settings, nil
}

func rainbondClusterGatewayIPs(obj *unstructured.Unstructured) ([]string, error) {
	gatewayIngressIPs, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "gatewayIngressIPs")
	if err != nil {
		return nil, err
	}
	if ips := normalizeIPv4List(gatewayIngressIPs); len(ips) > 0 {
		return ips, nil
	}

	nodes, _, err := unstructured.NestedSlice(obj.Object, "spec", "nodesForGateway")
	if err != nil {
		return nil, err
	}
	ips := make([]string, 0, len(nodes))
	for _, item := range nodes {
		node, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if ip := normalizeIPv4(fmt.Sprint(node["internalIP"])); ip != "" {
			ips = appendUniqueString(ips, ip)
			continue
		}
		if ip := normalizeIPv4(fmt.Sprint(node["externalIP"])); ip != "" {
			ips = appendUniqueString(ips, ip)
		}
	}
	return ips, nil
}

func (p *Provisioner) registryGatewayHostIPs(ctx context.Context) ([]string, error) {
	pods, err := p.kubeClient.CoreV1().Pods(rainbondSystemNamespace()).List(ctx, metav1.ListOptions{
		LabelSelector: config.RegistryGatewayPodSelector,
	})
	if err != nil {
		return nil, err
	}
	ips := make([]string, 0, len(pods.Items))
	for i := range pods.Items {
		if ip := p.preferredGatewayHostIPv4(ctx, &pods.Items[i]); ip != "" {
			ips = appendUniqueString(ips, ip)
		}
	}
	if len(ips) > 0 {
		return ips, nil
	}
	return nil, fmt.Errorf("no usable IPv4 host address found for pods matching %q in namespace %q", config.RegistryGatewayPodSelector, rainbondSystemNamespace())
}

func (p *Provisioner) preferredGatewayHostIPv4(ctx context.Context, pod *corev1.Pod) string {
	if pod == nil {
		return ""
	}
	if pod.Spec.NodeName != "" {
		node, err := p.kubeClient.CoreV1().Nodes().Get(ctx, pod.Spec.NodeName, metav1.GetOptions{})
		if err == nil {
			if ip := firstIPv4NodeAddress(node.Status.Addresses, corev1.NodeInternalIP); ip != "" {
				return ip
			}
			if ip := firstIPv4NodeAddress(node.Status.Addresses, corev1.NodeExternalIP); ip != "" {
				return ip
			}
		}
	}
	return normalizeIPv4(pod.Status.HostIP)
}

func firstIPv4NodeAddress(addresses []corev1.NodeAddress, addressType corev1.NodeAddressType) string {
	for _, address := range addresses {
		if address.Type != addressType {
			continue
		}
		if ip := normalizeIPv4(address.Address); ip != "" {
			return ip
		}
	}
	return ""
}

func normalizeIPv4(raw string) string {
	ip := net.ParseIP(strings.TrimSpace(raw))
	if ip == nil || ip.To4() == nil {
		return ""
	}
	return ip.To4().String()
}

func normalizeIPv4List(raw []string) []string {
	ips := make([]string, 0, len(raw))
	for _, item := range raw {
		if ip := normalizeIPv4(item); ip != "" {
			ips = appendUniqueString(ips, ip)
		}
	}
	return ips
}

func appendUniqueString(items []string, item string) []string {
	if item == "" {
		return items
	}
	for _, existing := range items {
		if existing == item {
			return items
		}
	}
	return append(items, item)
}

func normalizeRegistryDomain(raw string) string {
	domain := strings.TrimSpace(raw)
	if domain == "" {
		return ""
	}
	if strings.Contains(domain, "://") {
		if parsed, err := url.Parse(domain); err == nil && parsed.Host != "" {
			domain = parsed.Host
		}
	}
	domain = strings.Trim(domain, "/")
	if index := strings.Index(domain, "/"); index >= 0 {
		domain = domain[:index]
	}
	return domain
}

func registryDNSHostname(registryDomain string) string {
	host := normalizeRegistryDomain(registryDomain)
	if splitHost, _, err := net.SplitHostPort(host); err == nil {
		return strings.Trim(splitHost, "[]")
	}
	return strings.Trim(host, "[]")
}

func rainbondSystemNamespace() string {
	namespace := strings.TrimSpace(os.Getenv("RBD_NAMESPACE"))
	if namespace == "" {
		return config.RainbondSystemNamespace
	}
	return namespace
}

func upsertCoreDNSRegistryHosts(corefile string, gatewayIPs, hostnames []string) string {
	trimmed := strings.TrimRight(corefile, "\n")
	if trimmed == "" {
		return strings.Join(renderCoreDNSServerBlock(gatewayIPs, hostnames), "\n") + "\n"
	}

	lines := strings.Split(trimmed, "\n")
	if start, end, indent, ok := findManagedRegistryDNSBlock(lines); ok {
		return replaceLines(lines, start, end, renderManagedRegistryDNSBlock(indent, gatewayIPs, hostnames))
	}

	if start, end, entryIndent, hasFallthrough, ok := findCoreDNSHostsBlock(lines); ok {
		result := make([]string, 0, len(lines)+4)
		result = append(result, lines[:start+1]...)
		result = append(result, renderManagedRegistryDNSBlock(entryIndent, gatewayIPs, hostnames)...)
		result = append(result, lines[start+1:end]...)
		if !hasFallthrough {
			result = append(result, entryIndent+"fallthrough")
		}
		result = append(result, lines[end:]...)
		return strings.Join(result, "\n") + "\n"
	}

	insertAt := findCoreDNSServerOpen(lines)
	if insertAt == -1 {
		return strings.Join(renderCoreDNSServerBlock(gatewayIPs, hostnames), "\n") + "\n"
	}

	serverIndent := leadingWhitespace(lines[insertAt]) + "    "
	result := make([]string, 0, len(lines)+6)
	result = append(result, lines[:insertAt+1]...)
	result = append(result, renderCoreDNSHostsPluginBlock(serverIndent, gatewayIPs, hostnames)...)
	result = append(result, lines[insertAt+1:]...)
	return strings.Join(result, "\n") + "\n"
}

func removeManagedRegistryDNSBlock(corefile string) string {
	trimmed := strings.TrimRight(corefile, "\n")
	if trimmed == "" {
		return ""
	}

	lines := strings.Split(trimmed, "\n")
	start, end, _, found := findManagedRegistryDNSBlock(lines)
	if !found {
		return corefile
	}
	return replaceLines(lines, start, end, nil)
}

func renderCoreDNSServerBlock(gatewayIPs, hostnames []string) []string {
	return append([]string{".:53 {"}, append(renderCoreDNSHostsPluginBlock("    ", gatewayIPs, hostnames), "}")...)
}

func renderCoreDNSHostsPluginBlock(indent string, gatewayIPs, hostnames []string) []string {
	entryIndent := indent + "    "
	lines := []string{indent + "hosts {"}
	lines = append(lines, renderManagedRegistryDNSBlock(entryIndent, gatewayIPs, hostnames)...)
	lines = append(lines, entryIndent+"fallthrough", indent+"}")
	return lines
}

func renderManagedRegistryDNSBlock(indent string, gatewayIPs, hostnames []string) []string {
	lines := []string{indent + "# BEGIN rainbond-vm registry dns"}
	for _, gatewayIP := range gatewayIPs {
		ip := normalizeIPv4(gatewayIP)
		if ip == "" {
			continue
		}
		lines = append(lines, indent+ip+" "+strings.Join(hostnames, " "))
	}
	lines = append(lines, indent+"# END rainbond-vm registry dns")
	return lines
}

func findManagedRegistryDNSBlock(lines []string) (int, int, string, bool) {
	for i, line := range lines {
		if !strings.Contains(line, "# BEGIN rainbond-vm registry dns") {
			continue
		}
		for j := i + 1; j < len(lines); j++ {
			if strings.Contains(lines[j], "# END rainbond-vm registry dns") {
				return i, j, leadingWhitespace(line), true
			}
		}
		return i, i, leadingWhitespace(line), true
	}
	return 0, 0, "", false
}

func findCoreDNSHostsBlock(lines []string) (int, int, string, bool, bool) {
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !strings.HasPrefix(trimmed, "hosts") || !strings.Contains(trimmed, "{") {
			continue
		}
		depth := braceDelta(line)
		hasFallthrough := false
		for j := i + 1; j < len(lines); j++ {
			next := strings.TrimSpace(lines[j])
			if next == "fallthrough" || strings.HasPrefix(next, "fallthrough ") {
				hasFallthrough = true
			}
			depth += braceDelta(lines[j])
			if depth <= 0 {
				return i, j, leadingWhitespace(line) + "    ", hasFallthrough, true
			}
		}
	}
	return 0, 0, "", false, false
}

func findCoreDNSServerOpen(lines []string) int {
	for i, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasSuffix(trimmed, "{") && strings.Contains(trimmed, ".:53") {
			return i
		}
	}
	for i, line := range lines {
		if strings.Contains(line, "{") {
			return i
		}
	}
	return -1
}

func replaceLines(lines []string, start, end int, replacement []string) string {
	result := make([]string, 0, len(lines)-end+start+len(replacement))
	result = append(result, lines[:start]...)
	result = append(result, replacement...)
	if end+1 < len(lines) {
		result = append(result, lines[end+1:]...)
	}
	return strings.Join(result, "\n") + "\n"
}

func leadingWhitespace(line string) string {
	return line[:len(line)-len(strings.TrimLeft(line, " \t"))]
}

func braceDelta(line string) int {
	return strings.Count(line, "{") - strings.Count(line, "}")
}

func baseKubeVirt() *unstructured.Unstructured {
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "kubevirt.io/v1",
			"kind":       "KubeVirt",
			"metadata": map[string]any{
				"name":      config.KubeVirtName,
				"namespace": config.PluginNamespace,
			},
			"spec": map[string]any{
				"workloadUpdateStrategy": map[string]any{
					"workloadUpdateMethods": []any{
						config.KubeVirtDefaultWorkloadUpdateMethod,
					},
				},
				"configuration": map[string]any{
					"developerConfiguration": map[string]any{
						"featureGates": stringSliceToAny(config.RequiredKubeVirtFeatureGates),
					},
					"supportContainerResources": []any{
						vmExportSupportContainerResource(),
					},
					"vmRolloutStrategy": config.KubeVirtDefaultVMRolloutStrategy,
					"liveUpdateConfiguration": map[string]any{
						"maxHotplugRatio": config.KubeVirtDefaultMaxHotplugRatio,
					},
					"imagePullPolicy": "IfNotPresent",
				},
				"imagePullPolicy": "IfNotPresent",
			},
		},
	}
}

func reconcileKubeVirtDefaults(obj *unstructured.Unstructured) (bool, error) {
	changed := false

	featureGates, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates")
	if err != nil {
		return false, err
	}
	mergedFeatureGates := mergeManagedFeatureGates(featureGates, config.RequiredKubeVirtFeatureGates)
	if !reflect.DeepEqual(featureGates, mergedFeatureGates) {
		if err := unstructured.SetNestedStringSlice(obj.Object, mergedFeatureGates, "spec", "configuration", "developerConfiguration", "featureGates"); err != nil {
			return false, err
		}
		changed = true
	}

	workloadUpdateMethods, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "workloadUpdateStrategy", "workloadUpdateMethods")
	if err != nil {
		return false, err
	}
	mergedWorkloadUpdateMethods := mergeUniqueStrings(workloadUpdateMethods, []string{config.KubeVirtDefaultWorkloadUpdateMethod})
	if !reflect.DeepEqual(workloadUpdateMethods, mergedWorkloadUpdateMethods) {
		if err := unstructured.SetNestedStringSlice(obj.Object, mergedWorkloadUpdateMethods, "spec", "workloadUpdateStrategy", "workloadUpdateMethods"); err != nil {
			return false, err
		}
		changed = true
	}

	vmRolloutStrategy, found, err := unstructured.NestedString(obj.Object, "spec", "configuration", "vmRolloutStrategy")
	if err != nil {
		return false, err
	}
	if !found || vmRolloutStrategy != config.KubeVirtDefaultVMRolloutStrategy {
		if err := unstructured.SetNestedField(obj.Object, config.KubeVirtDefaultVMRolloutStrategy, "spec", "configuration", "vmRolloutStrategy"); err != nil {
			return false, err
		}
		changed = true
	}

	maxHotplugRatio, found, err := unstructured.NestedInt64(obj.Object, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio")
	if err != nil {
		return false, err
	}
	if !found || maxHotplugRatio != config.KubeVirtDefaultMaxHotplugRatio {
		if err := unstructured.SetNestedField(obj.Object, config.KubeVirtDefaultMaxHotplugRatio, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio"); err != nil {
			return false, err
		}
		changed = true
	}

	supportContainerResources, _, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "supportContainerResources")
	if err != nil {
		return false, err
	}
	mergedSupportContainerResources := mergeSupportContainerResources(
		supportContainerResources,
		vmExportSupportContainerResource(),
		config.KubeVirtVMExportSupportType,
	)
	if !reflect.DeepEqual(supportContainerResources, mergedSupportContainerResources) {
		if err := unstructured.SetNestedSlice(obj.Object, mergedSupportContainerResources, "spec", "configuration", "supportContainerResources"); err != nil {
			return false, err
		}
		changed = true
	}

	return changed, nil
}

func reconcileCDIDefaults(obj *unstructured.Unstructured, registryDomain string) (bool, error) {
	changed := false

	insecureRegistries, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "config", "insecureRegistries")
	if err != nil {
		return false, err
	}
	mergedInsecureRegistries := mergeUniqueStrings(insecureRegistries, []string{registryDomain})
	if !reflect.DeepEqual(insecureRegistries, mergedInsecureRegistries) {
		if err := unstructured.SetNestedStringSlice(obj.Object, mergedInsecureRegistries, "spec", "config", "insecureRegistries"); err != nil {
			return false, err
		}
		changed = true
	}

	podResourceRequirements := cdiPodResourceRequirements()
	existingPodResourceRequirements, found, err := unstructured.NestedMap(obj.Object, "spec", "config", "podResourceRequirements")
	if err != nil {
		return false, err
	}
	if !found || !reflect.DeepEqual(existingPodResourceRequirements, podResourceRequirements) {
		if err := unstructured.SetNestedMap(obj.Object, podResourceRequirements, "spec", "config", "podResourceRequirements"); err != nil {
			return false, err
		}
		changed = true
	}

	return changed, nil
}

func mergeManagedFeatureGates(existing, defaults []string) []string {
	result := make([]string, 0, len(existing)+len(defaults))
	seen := make(map[string]struct{}, len(existing)+len(defaults))

	add := func(item string) {
		if item == "" || config.IsDeprecatedKubeVirtFeatureGate(item) {
			return
		}
		if _, ok := seen[item]; ok {
			return
		}
		seen[item] = struct{}{}
		result = append(result, item)
	}

	for _, item := range existing {
		add(item)
	}
	for _, item := range defaults {
		add(item)
	}

	return result
}

func mergeUniqueStrings(existing, defaults []string) []string {
	result := make([]string, 0, len(existing)+len(defaults))
	seen := make(map[string]struct{}, len(existing)+len(defaults))

	for _, item := range existing {
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		result = append(result, item)
	}

	for _, item := range defaults {
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		result = append(result, item)
	}

	return result
}

func stringSliceToAny(items []string) []any {
	result := make([]any, 0, len(items))
	for _, item := range items {
		result = append(result, item)
	}
	return result
}

func vmExportSupportContainerResource() map[string]any {
	return map[string]any{
		"type": config.KubeVirtVMExportSupportType,
		"resources": map[string]any{
			"requests": map[string]any{
				"cpu":    config.KubeVirtVMExportCPURequest,
				"memory": config.KubeVirtVMExportMemoryRequest,
			},
			"limits": map[string]any{
				"cpu":    config.KubeVirtVMExportCPULimit,
				"memory": config.KubeVirtVMExportMemoryLimit,
			},
		},
	}
}

func mergeSupportContainerResources(existing []any, managed map[string]any, managedType string) []any {
	result := make([]any, 0, len(existing)+1)
	replaced := false
	for _, item := range existing {
		entry, ok := item.(map[string]any)
		if !ok {
			result = append(result, item)
			continue
		}
		if entry["type"] == managedType {
			result = append(result, managed)
			replaced = true
			continue
		}
		result = append(result, item)
	}
	if !replaced {
		result = append(result, managed)
	}
	return result
}

func baseCDI(registryDomain string) *unstructured.Unstructured {
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "cdi.kubevirt.io/v1beta1",
			"kind":       "CDI",
			"metadata": map[string]any{
				"name": config.CDIName,
			},
			"spec": map[string]any{
				"config": map[string]any{
					"featureGates": []any{
						"HonorWaitForFirstConsumer",
						"WebhookPvcRendering",
					},
					"insecureRegistries": []any{
						registryDomain,
					},
					"podResourceRequirements": cdiPodResourceRequirements(),
				},
				"imagePullPolicy": "IfNotPresent",
				"infra": map[string]any{
					"nodeSelector": map[string]any{
						"kubernetes.io/os": "linux",
					},
				},
				"workload": map[string]any{
					"nodeSelector": map[string]any{
						"kubernetes.io/os": "linux",
					},
				},
			},
		},
	}
}

func cdiPodResourceRequirements() map[string]any {
	return map[string]any{
		"requests": map[string]any{
			"cpu":    config.CDIPodCPURequest,
			"memory": config.CDIPodMemoryRequest,
		},
		"limits": map[string]any{
			"cpu":    config.CDIPodCPULimit,
			"memory": config.CDIPodMemoryLimit,
		},
	}
}
