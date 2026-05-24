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

func TestReconcileMatchesExistingScrapeConfigIndent(t *testing.T) {
	ctx := context.Background()
	initialConfig := strings.Join([]string{
		"global:",
		"    scrape_interval: 5s",
		"scrape_configs:",
		"    - honor_labels: true",
		"      job_name: gpu-observer",
		"      metrics_path: /metrics",
		"      scrape_interval: 5s",
		"      scrape_timeout: 3s",
		"      static_configs:",
		"        - targets:",
		"            - gpu-observer.rbd-plugins.svc.cluster.local:9108",
		"",
	}, "\n")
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
	if !strings.Contains(promConfig, "\n    # BEGIN rainbond-vm managed\n") {
		t.Fatalf("expected managed block marker to align with existing 4-space scrape config indent, got:\n%s", promConfig)
	}
	if !strings.Contains(promConfig, "\n    - job_name: kubevirt-vm\n") {
		t.Fatalf("expected kubevirt-vm job to align with existing 4-space scrape config indent, got:\n%s", promConfig)
	}
	if strings.Contains(promConfig, "\n  # BEGIN rainbond-vm managed\n") {
		t.Fatalf("expected no 2-space managed block marker in 4-space scrape config, got:\n%s", promConfig)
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
	initialConfig := "scrape_configs:\n  - job_name: existing\n" + renderManagedBlock("  ") + "\n"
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

func TestReconcileDoesNotAppendManagedBlockWhenKubeVirtJobAlreadyExists(t *testing.T) {
	ctx := context.Background()
	initialConfig := strings.Join([]string{
		"scrape_configs:",
		"  - bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token",
		"    honor_labels: true",
		"    job_name: kubevirt-vm",
		"    kubernetes_sd_configs:",
		"      - role: endpoints",
		"    metrics_path: /metrics",
		"    relabel_configs:",
		"      - action: keep",
		"        regex: rbd-plugins",
		"        source_labels:",
		"          - __meta_kubernetes_namespace",
		"    scheme: https",
		"    scrape_interval: 15s",
		"    scrape_timeout: 10s",
		"",
	}, "\n")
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
	promConfig := cm.Data["prometheus.yml"]
	if got := strings.Count(promConfig, "job_name: kubevirt-vm"); got != 1 {
		t.Fatalf("expected exactly one kubevirt-vm scrape job, got %d in config:\n%s", got, promConfig)
	}
	if strings.Contains(promConfig, managedBlockStart) || strings.Contains(promConfig, managedBlockEnd) {
		t.Fatalf("expected existing unmanaged kubevirt-vm job to remain unmanaged, got:\n%s", promConfig)
	}
	if got := cm.Data["prometheus.yml"]; got != initialConfig {
		t.Fatalf("expected prometheus config to stay unchanged, got:\n%s", got)
	}
	if _, err := kubeClient.CoreV1().Pods("rbd-system").Get(ctx, "rbd-monitor-0", metav1.GetOptions{}); err != nil {
		t.Fatalf("expected monitor pod to remain when config matches, got err=%v", err)
	}
}

func TestReconcileRemovesManagedBlockWhenUnmanagedKubeVirtJobExists(t *testing.T) {
	ctx := context.Background()
	initialConfig := strings.Join([]string{
		"scrape_configs:",
		"  - bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token",
		"    honor_labels: true",
		"    job_name: kubevirt-vm",
		"    kubernetes_sd_configs:",
		"      - role: endpoints",
		"    metrics_path: /metrics",
		"    scheme: https",
		"    scrape_interval: 15s",
		"    scrape_timeout: 10s",
		"  - job_name: gpu-observer",
		"    honor_labels: true",
		"    metrics_path: /metrics",
		"  # BEGIN rainbond-vm managed",
		"  - job_name: kubevirt-vm",
		"    honor_labels: true",
		"    scrape_interval: 15s",
		"  # END rainbond-vm managed",
		"",
	}, "\n")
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
	promConfig := cm.Data["prometheus.yml"]
	if got := strings.Count(promConfig, "job_name: kubevirt-vm"); got != 1 {
		t.Fatalf("expected exactly one kubevirt-vm scrape job, got %d in config:\n%s", got, promConfig)
	}
	if strings.Contains(promConfig, managedBlockStart) || strings.Contains(promConfig, managedBlockEnd) {
		t.Fatalf("expected managed block to be removed when an unmanaged kubevirt-vm job exists, got:\n%s", promConfig)
	}
	if !strings.Contains(promConfig, "job_name: gpu-observer") {
		t.Fatalf("expected unrelated scrape jobs to remain, got:\n%s", promConfig)
	}
	if _, err := kubeClient.CoreV1().Pods("rbd-system").Get(ctx, "rbd-monitor-0", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatalf("expected monitor pod to restart after config cleanup, got err=%v", err)
	}
}

func TestReconcileCollapsesDuplicateManagedBlocks(t *testing.T) {
	ctx := context.Background()
	initialConfig := strings.Join([]string{
		"scrape_configs:",
		"  - job_name: dcgm-exporter",
		"    honor_labels: true",
		"    metrics_path: /metrics",
		"    scrape_interval: 5s",
		"    scrape_timeout: 3s",
		"    static_configs:",
		"      - targets: ['dcgm-exporter.rbd-plugins.svc.cluster.local:9400']",
		"  - job_name: gpu-observer",
		"    honor_labels: true",
		"    metrics_path: /metrics",
		"    scrape_interval: 5s",
		"    scrape_timeout: 3s",
		"    static_configs:",
		"      - targets: ['gpu-observer.rbd-plugins.svc.cluster.local:9108']",
		"  # BEGIN rainbond-vm managed",
		"  - job_name: kubevirt-vm",
		"    honor_labels: true",
		"    scrape_interval: 10s",
		"  # END rainbond-vm managed",
		"  # BEGIN rainbond-vm managed",
		"  - job_name: kubevirt-vm",
		"    honor_labels: true",
		"    scrape_interval: 12s",
		"  # END rainbond-vm managed",
		"",
	}, "\n")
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
	promConfig := cm.Data["prometheus.yml"]
	if got := strings.Count(promConfig, managedBlockStart); got != 1 {
		t.Fatalf("expected exactly one managed block start marker, got %d in config:\n%s", got, promConfig)
	}
	if got := strings.Count(promConfig, managedBlockEnd); got != 1 {
		t.Fatalf("expected exactly one managed block end marker, got %d in config:\n%s", got, promConfig)
	}
	if got := strings.Count(promConfig, "job_name: kubevirt-vm"); got != 1 {
		t.Fatalf("expected exactly one kubevirt-vm scrape job, got %d in config:\n%s", got, promConfig)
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
