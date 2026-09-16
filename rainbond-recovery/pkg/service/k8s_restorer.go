package service

import (
	"bytes"
	"context"
	"fmt"

	"github.com/sirupsen/logrus"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"
)

// K8sRestorer K8s资源恢复器
type K8sRestorer struct {
	client *kubernetes.Clientset
	ctx    context.Context
}

// NewK8sRestorer 创建K8s资源恢复器
// kubeconfigPath 为空时，使用 InClusterConfig
func NewK8sRestorer(kubeconfigPath string) (*K8sRestorer, error) {
	var config *rest.Config
	var err error

	if kubeconfigPath == "" {
		// 使用 InClusterConfig（在Pod内运行时）
		config, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to get in-cluster config: %w", err)
		}
		logrus.Info("Using in-cluster K8s config for restore")
	} else {
		// 使用指定的 kubeconfig 文件
		config, err = clientcmd.BuildConfigFromFlags("", kubeconfigPath)
		if err != nil {
			return nil, fmt.Errorf("failed to build kubeconfig: %w", err)
		}
		logrus.Infof("Using kubeconfig from: %s", kubeconfigPath)
	}

	clientset, err := kubernetes.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create K8s clientset: %w", err)
	}

	return &K8sRestorer{
		client: clientset,
		ctx:    context.Background(),
	}, nil
}

// RestoreOptions K8s资源恢复选项
type K8sRestoreOptions struct {
	// CreateNamespaces 是否自动创建不存在的namespace
	CreateNamespaces bool
	// UpdateExisting 是否更新已存在的资源（Apply模式）
	UpdateExisting bool
	// SkipPVs 是否跳过PV恢复（某些情况下PV由存储系统自动创建）
	SkipPVs bool
	// DryRun 是否只是模拟运行，不实际创建资源
	DryRun bool
}

// RestoreResult K8s资源恢复结果
type K8sRestoreResult struct {
	// Namespaces 创建的namespace列表
	NamespacesCreated []string
	// PVsRestored 恢复的PV列表
	PVsRestored []string
	// PVsUpdated 更新的PV列表
	PVsUpdated []string
	// PVsSkipped 跳过的PV列表
	PVsSkipped []string
	// PVCsRestored 恢复的PVC列表
	PVCsRestored []string
	// PVCsUpdated 更新的PVC列表
	PVCsUpdated []string
	// PVCsSkipped 跳过的PVC列表
	PVCsSkipped []string
	// Warnings 警告信息
	Warnings []string
	// Errors 错误信息
	Errors []string
}

// RestoreResources 恢复K8s资源
func (r *K8sRestorer) RestoreResources(resources *K8sResources, opts *K8sRestoreOptions) (*K8sRestoreResult, error) {
	logrus.Info("Starting K8s resources restore...")

	result := &K8sRestoreResult{
		NamespacesCreated: []string{},
		PVsRestored:       []string{},
		PVsUpdated:        []string{},
		PVsSkipped:        []string{},
		PVCsRestored:      []string{},
		PVCsUpdated:       []string{},
		PVCsSkipped:       []string{},
		Warnings:          []string{},
		Errors:            []string{},
	}

	if opts == nil {
		opts = &K8sRestoreOptions{
			CreateNamespaces: true,
			UpdateExisting:   true,
			SkipPVs:          false,
			DryRun:           false,
		}
	}

	// 1. 创建必要的namespace
	if opts.CreateNamespaces {
		namespaces := r.collectNamespaces(resources)
		for _, ns := range namespaces {
			created, err := r.ensureNamespace(ns, opts.DryRun)
			if err != nil {
				msg := fmt.Sprintf("Failed to create namespace %s: %v", ns, err)
				logrus.Warn(msg)
				result.Warnings = append(result.Warnings, msg)
			} else if created {
				result.NamespacesCreated = append(result.NamespacesCreated, ns)
				logrus.Infof("Created namespace: %s", ns)
			}
		}
	}

	// 2. 恢复PV（先恢复PV，再恢复PVC，因为PVC依赖PV）
	if !opts.SkipPVs {
		for _, pv := range resources.PVs {
			action, err := r.restorePV(pv, opts)
			if err != nil {
				msg := fmt.Sprintf("Failed to restore PV %s: %v", pv.Name, err)
				logrus.Error(msg)
				result.Errors = append(result.Errors, msg)
				continue
			}

			switch action {
			case "created":
				result.PVsRestored = append(result.PVsRestored, pv.Name)
				logrus.Infof("Created PV: %s", pv.Name)
			case "updated":
				result.PVsUpdated = append(result.PVsUpdated, pv.Name)
				logrus.Infof("Updated PV: %s", pv.Name)
			case "skipped":
				result.PVsSkipped = append(result.PVsSkipped, pv.Name)
				logrus.Debugf("Skipped PV: %s (already exists)", pv.Name)
			}
		}
	} else {
		logrus.Info("Skipping PV restore as per options")
	}

	// 3. 恢复PVC
	for _, pvc := range resources.PVCs {
		action, err := r.restorePVC(pvc, opts)
		if err != nil {
			msg := fmt.Sprintf("Failed to restore PVC %s/%s: %v", pvc.Namespace, pvc.Name, err)
			logrus.Error(msg)
			result.Errors = append(result.Errors, msg)
			continue
		}

		pvcFullName := fmt.Sprintf("%s/%s", pvc.Namespace, pvc.Name)
		switch action {
		case "created":
			result.PVCsRestored = append(result.PVCsRestored, pvcFullName)
			logrus.Infof("Created PVC: %s", pvcFullName)
		case "updated":
			result.PVCsUpdated = append(result.PVCsUpdated, pvcFullName)
			logrus.Infof("Updated PVC: %s", pvcFullName)
		case "skipped":
			result.PVCsSkipped = append(result.PVCsSkipped, pvcFullName)
			logrus.Debugf("Skipped PVC: %s (already exists)", pvcFullName)
		}
	}

	logrus.Info("K8s resources restore completed")
	return result, nil
}

// collectNamespaces 收集所有需要的namespace
func (r *K8sRestorer) collectNamespaces(resources *K8sResources) []string {
	nsMap := make(map[string]bool)

	// 从PVC中收集namespace
	for _, pvc := range resources.PVCs {
		if pvc.Namespace != "" {
			nsMap[pvc.Namespace] = true
		}
	}

	// 转换为数组
	namespaces := []string{}
	for ns := range nsMap {
		namespaces = append(namespaces, ns)
	}

	return namespaces
}

// ensureNamespace 确保namespace存在，如果不存在则创建
// 返回 (是否创建, 错误)
func (r *K8sRestorer) ensureNamespace(name string, dryRun bool) (bool, error) {
	// 检查namespace是否已存在
	_, err := r.client.CoreV1().Namespaces().Get(r.ctx, name, metav1.GetOptions{})
	if err == nil {
		// Namespace已存在
		return false, nil
	}

	if !errors.IsNotFound(err) {
		// 其他错误
		return false, fmt.Errorf("failed to check namespace: %w", err)
	}

	// Namespace不存在，创建它
	if dryRun {
		logrus.Infof("[DryRun] Would create namespace: %s", name)
		return true, nil
	}

	ns := &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name: name,
			Labels: map[string]string{
				"restored-by": "rainbond-disaster-recovery",
			},
		},
	}

	_, err = r.client.CoreV1().Namespaces().Create(r.ctx, ns, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			// 并发情况下可能已经被创建
			return false, nil
		}
		return false, fmt.Errorf("failed to create namespace: %w", err)
	}

	return true, nil
}

// restorePV 恢复PersistentVolume
// 返回 (操作类型, 错误)，操作类型可以是: "created", "updated", "skipped"
func (r *K8sRestorer) restorePV(pv *corev1.PersistentVolume, opts *K8sRestoreOptions) (string, error) {
	if pv == nil {
		return "", fmt.Errorf("PV is nil")
	}

	// 检查PV是否已存在
	existingPV, err := r.client.CoreV1().PersistentVolumes().Get(r.ctx, pv.Name, metav1.GetOptions{})
	if err != nil && !errors.IsNotFound(err) {
		return "", fmt.Errorf("failed to check PV existence: %w", err)
	}

	pvExists := (err == nil)

	if pvExists {
		// PV已存在
		if !opts.UpdateExisting {
			// 不更新，跳过
			return "skipped", nil
		}

		// Apply模式：更新PV
		if opts.DryRun {
			logrus.Infof("[DryRun] Would update PV: %s", pv.Name)
			return "updated", nil
		}

		// 保留现有的ResourceVersion和UID
		pv.ObjectMeta.ResourceVersion = existingPV.ObjectMeta.ResourceVersion
		pv.ObjectMeta.UID = existingPV.ObjectMeta.UID

		// 更新PV（注意：某些字段可能是不可变的，如PV的容量和访问模式）
		_, err = r.client.CoreV1().PersistentVolumes().Update(r.ctx, pv, metav1.UpdateOptions{})
		if err != nil {
			return "", fmt.Errorf("failed to update PV: %w", err)
		}

		return "updated", nil
	}

	// PV不存在，创建新的
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create PV: %s", pv.Name)
		return "created", nil
	}

	// 确保元数据字段已清理（应该在导出时已经清理过）
	pv.ObjectMeta.ResourceVersion = ""
	pv.ObjectMeta.UID = ""
	pv.ObjectMeta.CreationTimestamp = metav1.Time{}

	_, err = r.client.CoreV1().PersistentVolumes().Create(r.ctx, pv, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			// 并发情况下可能已经被创建
			return "skipped", nil
		}
		return "", fmt.Errorf("failed to create PV: %w", err)
	}

	return "created", nil
}

// restorePVC 恢复PersistentVolumeClaim
// 返回 (操作类型, 错误)，操作类型可以是: "created", "updated", "skipped"
func (r *K8sRestorer) restorePVC(pvc *corev1.PersistentVolumeClaim, opts *K8sRestoreOptions) (string, error) {
	if pvc == nil {
		return "", fmt.Errorf("PVC is nil")
	}

	// 检查PVC是否已存在
	existingPVC, err := r.client.CoreV1().PersistentVolumeClaims(pvc.Namespace).Get(r.ctx, pvc.Name, metav1.GetOptions{})
	if err != nil && !errors.IsNotFound(err) {
		return "", fmt.Errorf("failed to check PVC existence: %w", err)
	}

	pvcExists := (err == nil)

	if pvcExists {
		// PVC已存在
		if !opts.UpdateExisting {
			// 不更新，跳过
			return "skipped", nil
		}

		// Apply模式：更新PVC
		if opts.DryRun {
			logrus.Infof("[DryRun] Would update PVC: %s/%s", pvc.Namespace, pvc.Name)
			return "updated", nil
		}

		// 保留现有的ResourceVersion和UID
		pvc.ObjectMeta.ResourceVersion = existingPVC.ObjectMeta.ResourceVersion
		pvc.ObjectMeta.UID = existingPVC.ObjectMeta.UID

		// PVC的某些字段是不可变的（如存储大小只能增大不能减小）
		// 这里我们只更新可变字段，如 labels 和 annotations
		existingPVC.ObjectMeta.Labels = pvc.ObjectMeta.Labels
		existingPVC.ObjectMeta.Annotations = pvc.ObjectMeta.Annotations

		_, err = r.client.CoreV1().PersistentVolumeClaims(pvc.Namespace).Update(r.ctx, existingPVC, metav1.UpdateOptions{})
		if err != nil {
			return "", fmt.Errorf("failed to update PVC: %w", err)
		}

		return "updated", nil
	}

	// PVC不存在，创建新的
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create PVC: %s/%s", pvc.Namespace, pvc.Name)
		return "created", nil
	}

	// 确保元数据字段已清理
	pvc.ObjectMeta.ResourceVersion = ""
	pvc.ObjectMeta.UID = ""
	pvc.ObjectMeta.CreationTimestamp = metav1.Time{}

	// 清理 VolumeName，让 K8s 重新绑定合适的 PV
	// 这对于跨集群恢复很重要
	pvc.Spec.VolumeName = ""

	_, err = r.client.CoreV1().PersistentVolumeClaims(pvc.Namespace).Create(r.ctx, pvc, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			// 并发情况下可能已经被创建
			return "skipped", nil
		}
		return "", fmt.Errorf("failed to create PVC: %w", err)
	}

	return "created", nil
}

// GetRestoreStats 获取恢复统计信息
func (result *K8sRestoreResult) GetRestoreStats() *K8sRestoreStats {
	return &K8sRestoreStats{
		NamespaceCount:  len(result.NamespacesCreated),
		PVCreated:       len(result.PVsRestored),
		PVUpdated:       len(result.PVsUpdated),
		PVSkipped:       len(result.PVsSkipped),
		PVCCreated:      len(result.PVCsRestored),
		PVCUpdated:      len(result.PVCsUpdated),
		PVCSkipped:      len(result.PVCsSkipped),
		WarningCount:    len(result.Warnings),
		ErrorCount:      len(result.Errors),
		TotalPVs:        len(result.PVsRestored) + len(result.PVsUpdated) + len(result.PVsSkipped),
		TotalPVCs:       len(result.PVCsRestored) + len(result.PVCsUpdated) + len(result.PVCsSkipped),
		SuccessfulPVs:   len(result.PVsRestored) + len(result.PVsUpdated),
		SuccessfulPVCs:  len(result.PVCsRestored) + len(result.PVCsUpdated),
	}
}

// K8sRestoreStats K8s资源恢复统计
type K8sRestoreStats struct {
	NamespaceCount int `json:"namespace_count"`  // 创建的namespace数量
	PVCreated      int `json:"pv_created"`       // 创建的PV数量
	PVUpdated      int `json:"pv_updated"`       // 更新的PV数量
	PVSkipped      int `json:"pv_skipped"`       // 跳过的PV数量
	PVCCreated     int `json:"pvc_created"`      // 创建的PVC数量
	PVCUpdated     int `json:"pvc_updated"`      // 更新的PVC数量
	PVCSkipped     int `json:"pvc_skipped"`      // 跳过的PVC数量
	WarningCount   int `json:"warning_count"`    // 警告数量
	ErrorCount     int `json:"error_count"`      // 错误数量
	TotalPVs       int `json:"total_pvs"`        // 总PV数量
	TotalPVCs      int `json:"total_pvcs"`       // 总PVC数量
	SuccessfulPVs  int `json:"successful_pvs"`   // 成功处理的PV数量
	SuccessfulPVCs int `json:"successful_pvcs"`  // 成功处理的PVC数量
}

// ParseK8sYAML 解析K8s资源YAML文档
func ParseK8sYAML(yamlData []byte) (*K8sResources, error) {
	logrus.Info("Parsing K8s resources YAML...")

	resources := &K8sResources{
		PVs:  []*corev1.PersistentVolume{},
		PVCs: []*corev1.PersistentVolumeClaim{},
	}

	// 分割YAML文档（由 --- 分隔）
	docs := bytes.Split(yamlData, []byte("\n---\n"))

	for i, doc := range docs {
		// 跳过空文档
		doc = bytes.TrimSpace(doc)
		if len(doc) == 0 {
			continue
		}

		// 解析为通用对象以获取Kind
		var meta metav1.TypeMeta
		if err := yaml.Unmarshal(doc, &meta); err != nil {
			logrus.Warnf("Failed to parse document %d metadata: %v", i, err)
			continue
		}

		// 根据Kind解析为对应的类型
		switch meta.Kind {
		case "PersistentVolume":
			var pv corev1.PersistentVolume
			if err := yaml.Unmarshal(doc, &pv); err != nil {
				logrus.Warnf("Failed to parse PersistentVolume %d: %v", i, err)
				continue
			}
			resources.PVs = append(resources.PVs, &pv)
			logrus.Debugf("Parsed PersistentVolume: %s", pv.Name)

		case "PersistentVolumeClaim":
			var pvc corev1.PersistentVolumeClaim
			if err := yaml.Unmarshal(doc, &pvc); err != nil {
				logrus.Warnf("Failed to parse PersistentVolumeClaim %d: %v", i, err)
				continue
			}
			resources.PVCs = append(resources.PVCs, &pvc)
			logrus.Debugf("Parsed PersistentVolumeClaim: %s/%s", pvc.Namespace, pvc.Name)

		default:
			logrus.Debugf("Skipping unsupported resource kind: %s", meta.Kind)
		}
	}

	logrus.Infof("Parsed %d PVs and %d PVCs from YAML", len(resources.PVs), len(resources.PVCs))
	return resources, nil
}
