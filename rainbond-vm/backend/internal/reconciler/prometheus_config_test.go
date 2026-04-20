package reconciler

import (
	"context"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-vm/backend/internal/model"
	"gopkg.in/yaml.v3"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	kubefake "k8s.io/client-go/kubernetes/fake"
)

func TestReconcileSkipsWhenKubeVirtNotReady(t *testing.T) {
	ctx := context.Background()
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "prometheus-config",
				Namespace: "rbd-system",
			},
			Data: map[string]string{
				"prometheus.yml": "scrape_configs:\n  - job_name: existing\n",
			},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "rbd-monitor-0",
				Namespace: "rbd-system",
				Labels: map[string]string{
					"name": "rbd-monitor",
				},
			},
		},
	)

	reconciler := NewPrometheusConfigReconciler(Config{
		KubeClient: kubeClient,
		InstallStatusGetter: stubInstallStatusGetter{
			resp: model.InstallStatusResponse{
				KubeVirtCRDReady: true,
				KubeVirtCRExists: true,
				CDICRDReady:      true,
				CDICRExists:      true,
			},
		},
		KubeVirtConfigGetter: stubKubeVirtConfigGetter{
			resp: model.KubeVirtConfigResponse{
				KubeVirtExists: true,
				Phase:          "Deploying",
			},
		},
	})

	if err := reconciler.reconcile(ctx); err != nil {
		t.Fatalf("reconcile: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps("rbd-system").Get(ctx, "prometheus-config", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get configmap: %v", err)
	}
	if got := cm.Data["prometheus.yml"]; got != "scrape_configs:\n  - job_name: existing\n" {
		t.Fatalf("expected prometheus config to stay unchanged, got %q", got)
	}

	if _, err := kubeClient.CoreV1().Pods("rbd-system").Get(ctx, "rbd-monitor-0", metav1.GetOptions{}); err != nil {
		t.Fatalf("expected monitor pod to remain, got error: %v", err)
	}
}

func TestReconcileInsertsManagedBlock(t *testing.T) {
	ctx := context.Background()
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "prometheus-config",
				Namespace: "rbd-system",
			},
			Data: map[string]string{
				"prometheus.yml": "scrape_configs:\n  - job_name: existing\n",
			},
		},
	)

	reconciler := NewPrometheusConfigReconciler(Config{
		KubeClient: kubeClient,
		InstallStatusGetter: stubInstallStatusGetter{
			resp: model.InstallStatusResponse{
				KubeVirtCRDReady: true,
				KubeVirtCRExists: true,
				CDICRDReady:      true,
				CDICRExists:      true,
			},
		},
		KubeVirtConfigGetter: stubKubeVirtConfigGetter{
			resp: model.KubeVirtConfigResponse{
				KubeVirtExists: true,
				Phase:          "Deployed",
			},
		},
	})

	if err := reconciler.reconcile(ctx); err != nil {
		t.Fatalf("reconcile: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps("rbd-system").Get(ctx, "prometheus-config", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get configmap: %v", err)
	}
	promConfig := cm.Data["prometheus.yml"]
	if !strings.Contains(promConfig, "# BEGIN rainbond-vm managed") {
		t.Fatalf("expected managed block start marker, got %q", promConfig)
	}
	if !strings.Contains(promConfig, "job_name: kubevirt-vm") {
		t.Fatalf("expected kubevirt-vm scrape job, got %q", promConfig)
	}
	if !strings.Contains(promConfig, "role: endpoints") {
		t.Fatalf("expected endpoints discovery role, got %q", promConfig)
	}
	if !strings.Contains(promConfig, "__meta_kubernetes_service_label_prometheus_kubevirt_io") {
		t.Fatalf("expected service label based filtering, got %q", promConfig)
	}
	if !strings.Contains(promConfig, "\n  # BEGIN rainbond-vm managed") {
		t.Fatalf("expected managed block to remain indented under scrape_configs, got %q", promConfig)
	}
	if !strings.Contains(promConfig, "# END rainbond-vm managed") {
		t.Fatalf("expected managed block end marker, got %q", promConfig)
	}
	if !strings.Contains(promConfig, "job_name: existing") {
		t.Fatalf("expected existing scrape jobs to remain, got %q", promConfig)
	}

	var parsed map[string]any
	if err := yaml.Unmarshal([]byte(promConfig), &parsed); err != nil {
		t.Fatalf("expected generated prometheus config to be valid yaml, got err=%v config=%q", err, promConfig)
	}
}

func TestReconcileDeletesMonitorPodsAfterConfigUpdate(t *testing.T) {
	ctx := context.Background()
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "prometheus-config",
				Namespace: "rbd-system",
			},
			Data: map[string]string{
				"prometheus.yml": "scrape_configs:\n  - job_name: existing\n",
			},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "rbd-monitor-0",
				Namespace: "rbd-system",
				Labels: map[string]string{
					"name": "rbd-monitor",
				},
			},
		},
	)

	reconciler := NewPrometheusConfigReconciler(Config{
		KubeClient: kubeClient,
		InstallStatusGetter: stubInstallStatusGetter{
			resp: model.InstallStatusResponse{
				KubeVirtCRDReady: true,
				KubeVirtCRExists: true,
				CDICRDReady:      true,
				CDICRExists:      true,
			},
		},
		KubeVirtConfigGetter: stubKubeVirtConfigGetter{
			resp: model.KubeVirtConfigResponse{
				KubeVirtExists: true,
				Phase:          "Deployed",
			},
		},
	})

	if err := reconciler.reconcile(ctx); err != nil {
		t.Fatalf("reconcile: %v", err)
	}

	_, err := kubeClient.CoreV1().Pods("rbd-system").Get(ctx, "rbd-monitor-0", metav1.GetOptions{})
	if !apierrors.IsNotFound(err) {
		t.Fatalf("expected monitor pod to be deleted after config update, got err=%v", err)
	}
}

func TestReconcileDoesNotRestartMonitorWhenConfigMatches(t *testing.T) {
	ctx := context.Background()
	initialConfig := "scrape_configs:\n  - job_name: existing\n" + renderManagedBlock() + "\n"
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "prometheus-config",
				Namespace: "rbd-system",
			},
			Data: map[string]string{
				"prometheus.yml": initialConfig,
			},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "rbd-monitor-0",
				Namespace: "rbd-system",
				Labels: map[string]string{
					"name": "rbd-monitor",
				},
			},
		},
	)

	reconciler := NewPrometheusConfigReconciler(Config{
		KubeClient: kubeClient,
		InstallStatusGetter: stubInstallStatusGetter{
			resp: model.InstallStatusResponse{
				KubeVirtCRDReady: true,
				KubeVirtCRExists: true,
				CDICRDReady:      true,
				CDICRExists:      true,
			},
		},
		KubeVirtConfigGetter: stubKubeVirtConfigGetter{
			resp: model.KubeVirtConfigResponse{
				KubeVirtExists: true,
				Phase:          "Deployed",
			},
		},
	})

	if err := reconciler.reconcile(ctx); err != nil {
		t.Fatalf("reconcile: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps("rbd-system").Get(ctx, "prometheus-config", metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get configmap: %v", err)
	}
	if got := cm.Data["prometheus.yml"]; got != initialConfig {
		t.Fatalf("expected prometheus config to stay unchanged, got %q", got)
	}

	if _, err := kubeClient.CoreV1().Pods("rbd-system").Get(ctx, "rbd-monitor-0", metav1.GetOptions{}); err != nil {
		t.Fatalf("expected monitor pod to remain when config matches, got err=%v", err)
	}
}

type stubInstallStatusGetter struct {
	resp model.InstallStatusResponse
	err  error
}

func (s stubInstallStatusGetter) Get(context.Context) (model.InstallStatusResponse, error) {
	return s.resp, s.err
}

type stubKubeVirtConfigGetter struct {
	resp model.KubeVirtConfigResponse
	err  error
}

func (s stubKubeVirtConfigGetter) Get(context.Context) (model.KubeVirtConfigResponse, error) {
	return s.resp, s.err
}
