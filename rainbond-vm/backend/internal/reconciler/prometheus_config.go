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
	kubeVirtVMJobName   = "kubevirt-vm"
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
	desired := upsertManagedBlock(current, renderManagedBlock(detectScrapeConfigIndent(current)))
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

func renderManagedBlock(indent string) string {
	fieldIndent := indent + "  "
	nestedListIndent := fieldIndent + "  "
	nestedFieldIndent := nestedListIndent + "  "

	return strings.Join([]string{
		indent + managedBlockStart,
		indent + "- job_name: kubevirt-vm",
		fieldIndent + "honor_labels: true",
		fieldIndent + "scrape_interval: 15s",
		fieldIndent + "scrape_timeout: 10s",
		fieldIndent + "metrics_path: /metrics",
		fieldIndent + "scheme: https",
		fieldIndent + "kubernetes_sd_configs:",
		nestedListIndent + "- role: endpoints",
		fieldIndent + "bearer_token_file: /var/run/secrets/kubernetes.io/serviceaccount/token",
		fieldIndent + "tls_config:",
		nestedListIndent + "ca_file: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
		nestedListIndent + "insecure_skip_verify: true",
		fieldIndent + "relabel_configs:",
		nestedListIndent + "- source_labels: [__meta_kubernetes_namespace]",
		nestedFieldIndent + "regex: rbd-plugins",
		nestedFieldIndent + "action: keep",
		nestedListIndent + "- source_labels: [__meta_kubernetes_service_label_prometheus_kubevirt_io]",
		nestedFieldIndent + "regex: true",
		nestedFieldIndent + "action: keep",
		nestedListIndent + "- source_labels: [__meta_kubernetes_endpoint_port_name]",
		nestedFieldIndent + "regex: metrics",
		nestedFieldIndent + "action: keep",
		indent + managedBlockEnd,
	}, "\n")
}

func detectScrapeConfigIndent(current string) string {
	const defaultIndent = "  "

	lines := strings.Split(strings.TrimRight(current, "\n"), "\n")
	inScrapeConfigs := false
	scrapeConfigIndent := -1

	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if !inScrapeConfigs {
			if trimmed == "scrape_configs:" {
				inScrapeConfigs = true
				scrapeConfigIndent = len(line) - len(strings.TrimLeft(line, " \t"))
			}
			continue
		}

		if trimmed == "" {
			continue
		}

		lineIndent := len(line) - len(strings.TrimLeft(line, " \t"))
		if lineIndent <= scrapeConfigIndent {
			break
		}
		if strings.HasPrefix(trimmed, "- ") || strings.HasPrefix(trimmed, "#") {
			return line[:lineIndent]
		}
	}

	return defaultIndent
}

func upsertManagedBlock(current, managedBlock string) string {
	trimmed := strings.TrimRight(current, "\n")
	if trimmed == "" {
		return managedBlock + "\n"
	}

	lines := strings.Split(trimmed, "\n")
	managedLines := strings.Split(managedBlock, "\n")
	result := make([]string, 0, len(lines)+len(managedLines))
	inserted := false
	inManagedBlock := false
	hasUnmanagedKubeVirtVMJob := containsUnmanagedKubeVirtVMJob(lines)

	for _, line := range lines {
		switch {
		case strings.Contains(line, managedBlockStart):
			if !hasUnmanagedKubeVirtVMJob && !inserted {
				result = append(result, managedLines...)
				inserted = true
			}
			inManagedBlock = true
			continue
		case strings.Contains(line, managedBlockEnd):
			inManagedBlock = false
			continue
		case inManagedBlock:
			continue
		}

		result = append(result, line)
	}

	if !hasUnmanagedKubeVirtVMJob && !inserted {
		result = append(result, managedLines...)
	}

	return strings.Join(result, "\n") + "\n"
}

func containsUnmanagedKubeVirtVMJob(lines []string) bool {
	inManagedBlock := false
	for _, line := range lines {
		switch {
		case strings.Contains(line, managedBlockStart):
			inManagedBlock = true
			continue
		case strings.Contains(line, managedBlockEnd):
			inManagedBlock = false
			continue
		case inManagedBlock:
			continue
		}

		if isKubeVirtVMJobLine(line) {
			return true
		}
	}
	return false
}

func isKubeVirtVMJobLine(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !strings.HasPrefix(trimmed, "job_name:") {
		return false
	}
	value := strings.TrimSpace(strings.TrimPrefix(trimmed, "job_name:"))
	value = strings.Trim(value, `"'`)
	return value == kubeVirtVMJobName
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
