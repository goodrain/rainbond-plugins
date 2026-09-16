package service

import (
	"context"
	"fmt"

	"github.com/sirupsen/logrus"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"
)

// K8sExporter K8s资源导出器
type K8sExporter struct {
	client *kubernetes.Clientset
	ctx    context.Context
}

// NewK8sExporter 创建K8s资源导出器
// kubeconfigPath 为空时，使用 InClusterConfig
func NewK8sExporter(kubeconfigPath string) (*K8sExporter, error) {
	var config *rest.Config
	var err error

	if kubeconfigPath == "" {
		// 使用 InClusterConfig（在Pod内运行时）
		config, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to get in-cluster config: %w", err)
		}
		logrus.Info("Using in-cluster K8s config")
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

	return &K8sExporter{
		client: clientset,
		ctx:    context.Background(),
	}, nil
}

// K8sResources K8s资源集合
type K8sResources struct {
	PVCs []*corev1.PersistentVolumeClaim `json:"pvcs"`
	PVs  []*corev1.PersistentVolume      `json:"pvs"`
}

// ExportRainbondResources 导出Rainbond创建的所有K8s资源
// 只导出 creator=Rainbond 标签的 PVC 和对应的 PV
func (e *K8sExporter) ExportRainbondResources() (*K8sResources, error) {
	logrus.Info("Starting K8s resources export for Rainbond...")

	resources := &K8sResources{
		PVCs: []*corev1.PersistentVolumeClaim{},
		PVs:  []*corev1.PersistentVolume{},
	}

	// 导出所有 creator=Rainbond 的 PVC
	pvcs, err := e.exportPVCs()
	if err != nil {
		return nil, fmt.Errorf("failed to export PVCs: %w", err)
	}
	resources.PVCs = pvcs
	logrus.Infof("Exported %d PVCs", len(pvcs))

	// 导出对应的 PV
	pvs, err := e.exportPVs(pvcs)
	if err != nil {
		return nil, fmt.Errorf("failed to export PVs: %w", err)
	}
	resources.PVs = pvs
	logrus.Infof("Exported %d PVs", len(pvs))

	logrus.Info("K8s resources export completed")
	return resources, nil
}

// exportPVCs 导出所有 creator=Rainbond 标签的 PVC
func (e *K8sExporter) exportPVCs() ([]*corev1.PersistentVolumeClaim, error) {
	// 列出所有namespace的PVC，过滤 creator=Rainbond 标签
	pvcList, err := e.client.CoreV1().PersistentVolumeClaims("").List(e.ctx, metav1.ListOptions{
		LabelSelector: "creator=Rainbond",
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list PVCs: %w", err)
	}

	logrus.Debugf("Found %d PVCs with creator=Rainbond label", len(pvcList.Items))

	var pvcs []*corev1.PersistentVolumeClaim
	for i := range pvcList.Items {
		pvc := &pvcList.Items[i]
		// 清理元数据
		cleanedPVC := e.cleanPVC(pvc)
		pvcs = append(pvcs, cleanedPVC)
	}

	return pvcs, nil
}

// exportPVs 导出PVC对应的所有PV
func (e *K8sExporter) exportPVs(pvcs []*corev1.PersistentVolumeClaim) ([]*corev1.PersistentVolume, error) {
	pvMap := make(map[string]*corev1.PersistentVolume)

	for _, pvc := range pvcs {
		// 获取PVC绑定的PV名称
		pvName := pvc.Spec.VolumeName
		if pvName == "" {
			logrus.Debugf("PVC %s/%s has no bound PV, skipping", pvc.Namespace, pvc.Name)
			continue
		}

		// 如果已经导出过这个PV，跳过
		if _, exists := pvMap[pvName]; exists {
			continue
		}

		// 获取PV详情
		pv, err := e.client.CoreV1().PersistentVolumes().Get(e.ctx, pvName, metav1.GetOptions{})
		if err != nil {
			logrus.Warnf("Failed to get PV %s: %v", pvName, err)
			continue
		}

		// 清理元数据
		cleanedPV := e.cleanPV(pv)
		pvMap[pvName] = cleanedPV
	}

	// 转换为数组
	var pvs []*corev1.PersistentVolume
	for _, pv := range pvMap {
		pvs = append(pvs, pv)
	}

	return pvs, nil
}

// cleanPVC 清理PVC元数据
// 参考 rainbond/worker/appm/controller/export.go 中的处理方式
func (e *K8sExporter) cleanPVC(pvc *corev1.PersistentVolumeClaim) *corev1.PersistentVolumeClaim {
	// 创建副本，避免修改原始对象
	cleaned := pvc.DeepCopy()

	// 设置 APIVersion 和 Kind
	cleaned.APIVersion = "v1"
	cleaned.Kind = "PersistentVolumeClaim"

	// 清理不需要的元数据
	cleaned.ObjectMeta.ResourceVersion = ""
	cleaned.ObjectMeta.UID = ""
	cleaned.ObjectMeta.SelfLink = ""
	cleaned.ObjectMeta.CreationTimestamp = metav1.Time{}
	cleaned.ObjectMeta.Generation = 0
	cleaned.ObjectMeta.ManagedFields = nil

	// 清理 Finalizers（可选，根据需要保留）
	// cleaned.ObjectMeta.Finalizers = nil

	// 清理 OwnerReferences（避免恢复时的依赖问题）
	cleaned.ObjectMeta.OwnerReferences = nil

	// 清理 Status（恢复时会重新生成）
	cleaned.Status = corev1.PersistentVolumeClaimStatus{}

	// 清理 Annotations 中的动态字段
	if cleaned.ObjectMeta.Annotations != nil {
		delete(cleaned.ObjectMeta.Annotations, "pv.kubernetes.io/bind-completed")
		delete(cleaned.ObjectMeta.Annotations, "pv.kubernetes.io/bound-by-controller")
		delete(cleaned.ObjectMeta.Annotations, "volume.beta.kubernetes.io/storage-provisioner")
		delete(cleaned.ObjectMeta.Annotations, "volume.kubernetes.io/storage-provisioner")
	}

	return cleaned
}

// cleanPV 清理PV元数据
// 参考 rainbond/worker/appm/controller/export.go 中的处理方式
func (e *K8sExporter) cleanPV(pv *corev1.PersistentVolume) *corev1.PersistentVolume {
	// 创建副本，避免修改原始对象
	cleaned := pv.DeepCopy()

	// 设置 APIVersion 和 Kind
	cleaned.APIVersion = "v1"
	cleaned.Kind = "PersistentVolume"

	// 清理不需要的元数据
	cleaned.ObjectMeta.ResourceVersion = ""
	cleaned.ObjectMeta.UID = ""
	cleaned.ObjectMeta.SelfLink = ""
	cleaned.ObjectMeta.CreationTimestamp = metav1.Time{}
	cleaned.ObjectMeta.Generation = 0
	cleaned.ObjectMeta.ManagedFields = nil

	// 清理 Finalizers
	cleaned.ObjectMeta.Finalizers = nil

	// 清理 OwnerReferences
	cleaned.ObjectMeta.OwnerReferences = nil

	// 清理 Status（恢复时会重新生成）
	cleaned.Status = corev1.PersistentVolumeStatus{}

	// 清理 ClaimRef（避免恢复时的绑定冲突）
	// 注意：保留 ClaimRef 可能导致恢复到不同集群时出现问题
	// 这里设置为 nil，恢复时会重新绑定
	cleaned.Spec.ClaimRef = nil

	// 清理 Annotations 中的动态字段
	if cleaned.ObjectMeta.Annotations != nil {
		delete(cleaned.ObjectMeta.Annotations, "pv.kubernetes.io/bind-completed")
		delete(cleaned.ObjectMeta.Annotations, "pv.kubernetes.io/bound-by-controller")
		delete(cleaned.ObjectMeta.Annotations, "volume.beta.kubernetes.io/storage-provisioner")
		delete(cleaned.ObjectMeta.Annotations, "volume.kubernetes.io/storage-provisioner")
	}

	return cleaned
}

// ExportToYAML 导出资源为YAML格式
func (e *K8sExporter) ExportToYAML() ([]byte, error) {
	resources, err := e.ExportRainbondResources()
	if err != nil {
		return nil, err
	}

	var yamlBytes []byte

	// 导出所有PVC
	for i, pvc := range resources.PVCs {
		if i > 0 {
			yamlBytes = append(yamlBytes, []byte("\n---\n")...)
		}
		pvcYAML, err := yaml.Marshal(pvc)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal PVC %s/%s to YAML: %w", pvc.Namespace, pvc.Name, err)
		}
		yamlBytes = append(yamlBytes, pvcYAML...)
	}

	// 导出所有PV
	if len(resources.PVs) > 0 && len(resources.PVCs) > 0 {
		yamlBytes = append(yamlBytes, []byte("\n---\n")...)
	}
	for i, pv := range resources.PVs {
		if i > 0 {
			yamlBytes = append(yamlBytes, []byte("\n---\n")...)
		}
		pvYAML, err := yaml.Marshal(pv)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal PV %s to YAML: %w", pv.Name, err)
		}
		yamlBytes = append(yamlBytes, pvYAML...)
	}

	return yamlBytes, nil
}

// ExportToYAMLWithStats 导出为YAML并返回统计信息
func (e *K8sExporter) ExportToYAMLWithStats() ([]byte, *K8sExportStats, error) {
	resources, err := e.ExportRainbondResources()
	if err != nil {
		return nil, nil, err
	}

	stats := &K8sExportStats{
		PVCCount: len(resources.PVCs),
		PVCount:  len(resources.PVs),
	}

	yamlData, err := e.ExportToYAML()
	if err != nil {
		return nil, nil, err
	}

	return yamlData, stats, nil
}

// K8sExportStats K8s资源导出统计
type K8sExportStats struct {
	PVCCount int `json:"pvc_count"`
	PVCount  int `json:"pv_count"`
}
