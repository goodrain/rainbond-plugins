package reconciler

import (
	"context"
	"strings"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	"github.com/goodrain/rainbond-vm/backend/internal/model"
	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const (
	managedBlockStart   = "# BEGIN rainbond-vm managed"
	managedBlockEnd     = "# END rainbond-vm managed"
	defaultSyncInterval = time.Minute
)

type installStatusGetter interface {
	Get(context.Context) (model.InstallStatusResponse, error)
}

type kubeVirtConfigGetter interface {
	Get(context.Context) (model.KubeVirtConfigResponse, error)
}

// Config holds the dependencies for the Prometheus config reconciler.
type Config struct {
	KubeClient           kubernetes.Interface
	InstallStatusGetter  installStatusGetter
	KubeVirtConfigGetter kubeVirtConfigGetter
	Logger               *logrus.Logger
}

// PrometheusConfigReconciler syncs the managed Prometheus scrape block for KubeVirt VM metrics.
type PrometheusConfigReconciler struct {
	kubeClient           kubernetes.Interface
	installStatusGetter  installStatusGetter
	kubeVirtConfigGetter kubeVirtConfigGetter
	logger               *logrus.Logger
	syncInterval         time.Duration
}

// NewPrometheusConfigReconciler creates a new Prometheus config reconciler.
func NewPrometheusConfigReconciler(cfg Config) *PrometheusConfigReconciler {
	logger := cfg.Logger
	if logger == nil {
		logger = logrus.New()
	}

	return &PrometheusConfigReconciler{
		kubeClient:           cfg.KubeClient,
		installStatusGetter:  cfg.InstallStatusGetter,
		kubeVirtConfigGetter: cfg.KubeVirtConfigGetter,
		logger:               logger,
		syncInterval:         defaultSyncInterval,
	}
}

// Run periodically syncs Prometheus scrape configuration until the context is canceled.
func (r *PrometheusConfigReconciler) Run(ctx context.Context) error {
	if r == nil {
		<-ctx.Done()
		return ctx.Err()
	}

	if err := r.reconcile(ctx); err != nil {
		r.logger.WithError(err).Warn("Failed to reconcile KubeVirt monitoring config")
	}

	ticker := time.NewTicker(r.syncInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			if err := r.reconcile(ctx); err != nil {
				r.logger.WithError(err).Warn("Failed to reconcile KubeVirt monitoring config")
			}
		}
	}
}

func (r *PrometheusConfigReconciler) reconcile(ctx context.Context) error {
	if r == nil || r.installStatusGetter == nil || r.kubeVirtConfigGetter == nil {
		return nil
	}

	status, err := r.installStatusGetter.Get(ctx)
	if err != nil {
		return err
	}
	if !status.KubeVirtCRDReady || !status.KubeVirtCRExists || !status.CDICRDReady || !status.CDICRExists {
		return nil
	}

	kubeVirtConfig, err := r.kubeVirtConfigGetter.Get(ctx)
	if err != nil {
		return err
	}
	if !isKubeVirtReady(kubeVirtConfig) {
		return nil
	}

	if err := r.syncPrometheusConfig(ctx); err != nil {
		return err
	}

	return nil
}

func isKubeVirtReady(resp model.KubeVirtConfigResponse) bool {
	if !resp.KubeVirtExists {
		return false
	}
	if resp.Phase == "Deployed" {
		return true
	}
	for _, condition := range resp.Conditions {
		if condition.Type == "Available" && condition.Status == "True" {
			return true
		}
	}
	return false
}

func (r *PrometheusConfigReconciler) syncPrometheusConfig(ctx context.Context) error {
	if r.kubeClient == nil {
		return nil
	}

	configMap, err := r.kubeClient.CoreV1().ConfigMaps(config.PrometheusNamespace).Get(ctx, config.PrometheusConfigMapName, metav1.GetOptions{})
	if err != nil {
		return err
	}

	current := configMap.Data["prometheus.yml"]
	desired := upsertManagedBlock(current, renderManagedBlock())
	if desired == current {
		return nil
	}

	if configMap.Data == nil {
		configMap.Data = map[string]string{}
	}
	configMap.Data["prometheus.yml"] = desired
	if _, err = r.kubeClient.CoreV1().ConfigMaps(config.PrometheusNamespace).Update(ctx, configMap, metav1.UpdateOptions{}); err != nil {
		return err
	}
	return r.deleteMonitorPods(ctx)
}

func renderManagedBlock() string {
	return strings.Join([]string{
		"  " + managedBlockStart,
		"  - job_name: kubevirt-vm",
		"    honor_labels: true",
		"    scrape_interval: 15s",
		"    scrape_timeout: 10s",
		"    metrics_path: /metrics",
		"    scheme: https",
		"    kubernetes_sd_configs:",
		"      - role: endpoints",
		"    bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token",
		"    tls_config:",
		"      ca_file: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
		"      insecure_skip_verify: true",
		"    relabel_configs:",
		"      - source_labels: [__meta_kubernetes_namespace]",
		"        regex: rbd-plugins",
		"        action: keep",
		"      - source_labels: [__meta_kubernetes_service_label_prometheus_kubevirt_io]",
		"        regex: true",
		"        action: keep",
		"      - source_labels: [__meta_kubernetes_endpoint_port_name]",
		"        regex: metrics",
		"        action: keep",
		"  " + managedBlockEnd,
	}, "\n")
}

func upsertManagedBlock(current, managedBlock string) string {
	start := strings.Index(current, managedBlockStart)
	end := strings.Index(current, managedBlockEnd)
	if start >= 0 && end >= 0 && end >= start {
		lineStart := strings.LastIndex(current[:start], "\n")
		if lineStart == -1 {
			lineStart = 0
		} else {
			lineStart += 1
		}

		end += len(managedBlockEnd)
		lineEnd := strings.Index(current[end:], "\n")
		if lineEnd == -1 {
			lineEnd = len(current)
		} else {
			lineEnd = end + lineEnd + 1
		}

		replaced := current[:lineStart] + managedBlock
		if lineEnd < len(current) {
			replaced += current[lineEnd:]
		}
		return strings.TrimSuffix(replaced, "\n") + "\n"
	}

	trimmed := strings.TrimRight(current, "\n")
	if trimmed == "" {
		return managedBlock + "\n"
	}
	return trimmed + "\n" + managedBlock + "\n"
}

func (r *PrometheusConfigReconciler) deleteMonitorPods(ctx context.Context) error {
	pods, err := r.kubeClient.CoreV1().Pods(config.PrometheusNamespace).List(ctx, metav1.ListOptions{
		LabelSelector: config.PrometheusPodSelector,
	})
	if err != nil {
		return err
	}

	for _, pod := range pods.Items {
		if err := r.kubeClient.CoreV1().Pods(config.PrometheusNamespace).Delete(ctx, pod.Name, metav1.DeleteOptions{}); err != nil {
			return err
		}
	}
	return nil
}
