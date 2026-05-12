package provisioner

import (
	"context"
	"errors"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
)

// Provisioner bootstraps cluster-scoped KubeVirt resources once their CRDs exist.
type Provisioner struct {
	dynamicClient dynamic.Interface
}

// New creates a provisioner backed by a Kubernetes dynamic client.
func New(dynamicClient dynamic.Interface) *Provisioner {
	return &Provisioner{dynamicClient: dynamicClient}
}

// EnsureKubeVirt creates the base KubeVirt CR if it does not exist yet.
func (p *Provisioner) EnsureKubeVirt(ctx context.Context) error {
	if p == nil || p.dynamicClient == nil {
		return errors.New("dynamic client is required")
	}

	resource := p.dynamicClient.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace)
	if _, err := resource.Get(ctx, config.KubeVirtName, metav1.GetOptions{}); err == nil {
		return nil
	} else if !apierrors.IsNotFound(err) {
		return err
	}

	_, err := resource.Create(ctx, baseKubeVirt(), metav1.CreateOptions{})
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

	resource := p.dynamicClient.Resource(config.CDIGVR)
	if _, err := resource.Get(ctx, config.CDIName, metav1.GetOptions{}); err == nil {
		return nil
	} else if !apierrors.IsNotFound(err) {
		return err
	}

	_, err := resource.Create(ctx, baseCDI(), metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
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
						"LiveMigrate",
					},
				},
				"configuration": map[string]any{
					"developerConfiguration": map[string]any{
						"featureGates": []any{
							"VMExport",
							"Snapshot",
							"HostDevices",
							"HotplugVolumes",
							"DeclarativeHotplugVolumes",
						},
					},
					"vmRolloutStrategy": "LiveUpdate",
					"liveUpdateConfiguration": map[string]any{
						"maxHotplugRatio": int64(4),
					},
					"imagePullPolicy": "IfNotPresent",
				},
				"imagePullPolicy": "IfNotPresent",
			},
		},
	}
}

func baseCDI() *unstructured.Unstructured {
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
