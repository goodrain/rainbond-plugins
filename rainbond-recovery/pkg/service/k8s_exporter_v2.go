package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/goodrain/rainbond-recovery/pkg/config"
	"github.com/sirupsen/logrus"
	"gorm.io/gorm"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
	"sigs.k8s.io/yaml"
)

// K8sExporterV2 K8s资源导出器 V2版本
// 支持按命名空间导出所有工作负载资源
type K8sExporterV2 struct {
	client        *kubernetes.Clientset
	dynamicClient dynamic.Interface
	ctx           context.Context
	regionDB      *gorm.DB // Region数据库，用于查询租户信息
	config        *config.K8sConfig
}

// NewK8sExporterV2 创建 K8s 资源导出器 V2
func NewK8sExporterV2(kubeconfigPath string, regionDB *gorm.DB, cfg *config.K8sConfig) (*K8sExporterV2, error) {
	var restConfig *rest.Config
	var err error

	if kubeconfigPath == "" {
		// 使用 InClusterConfig（在Pod内运行时）
		restConfig, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to get in-cluster config: %w", err)
		}
		logrus.Info("Using in-cluster K8s config")
	} else {
		// 使用指定的 kubeconfig 文件
		restConfig, err = clientcmd.BuildConfigFromFlags("", kubeconfigPath)
		if err != nil {
			return nil, fmt.Errorf("failed to build kubeconfig: %w", err)
		}
		logrus.Infof("Using kubeconfig from: %s", kubeconfigPath)
	}

	clientset, err := kubernetes.NewForConfig(restConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create K8s clientset: %w", err)
	}

	dynamicClient, err := dynamic.NewForConfig(restConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create K8s dynamic client: %w", err)
	}

	if cfg == nil {
		cfg = config.LoadK8sConfig()
	}

	return &K8sExporterV2{
		client:        clientset,
		dynamicClient: dynamicClient,
		ctx:           context.Background(),
		regionDB:      regionDB,
		config:        cfg,
	}, nil
}

// NamespaceResources 单个命名空间的所有资源
type NamespaceResources struct {
	Namespace    string                          `json:"namespace"`
	Deployments  []*appsv1.Deployment            `json:"deployments,omitempty"`
	StatefulSets []*appsv1.StatefulSet           `json:"statefulsets,omitempty"`
	DaemonSets   []*appsv1.DaemonSet             `json:"daemonsets,omitempty"`
	Jobs         []*batchv1.Job                  `json:"jobs,omitempty"`
	CronJobs     []*batchv1.CronJob              `json:"cronjobs,omitempty"`
	Services     []*corev1.Service               `json:"services,omitempty"`
	ConfigMaps   []*corev1.ConfigMap             `json:"configmaps,omitempty"`
	Secrets      []*corev1.Secret                `json:"secrets,omitempty"`
	PVCs         []*corev1.PersistentVolumeClaim `json:"pvcs,omitempty"`
	// APISIX Ingress Controller CRDs
	ApisixRoutes    []*unstructured.Unstructured `json:"apisix_routes,omitempty"`
	ApisixUpstreams []*unstructured.Unstructured `json:"apisix_upstreams,omitempty"`
	ApisixTls       []*unstructured.Unstructured `json:"apisix_tls,omitempty"`
}

// K8sResourcesV2 所有K8s资源（按命名空间组织）
type K8sResourcesV2 struct {
	Version            string                         `json:"version"`
	TotalNamespaces    int                            `json:"total_namespaces"`
	NamespaceResources map[string]*NamespaceResources `json:"namespace_resources"` // key: namespace
	PVs                []*corev1.PersistentVolume     `json:"pvs,omitempty"`       // PV是全局资源
}

// ExportAllResources 导出所有命名空间的资源
func (e *K8sExporterV2) ExportAllResources() (*K8sResourcesV2, error) {
	logrus.Info("Starting K8s resources export V2...")

	resources := &K8sResourcesV2{
		Version:            "2.0",
		NamespaceResources: make(map[string]*NamespaceResources),
		PVs:                []*corev1.PersistentVolume{},
	}

	// 1. 获取所有租户的命名空间
	namespaces, err := e.getTenantNamespaces()
	if err != nil {
		return nil, fmt.Errorf("failed to get tenant namespaces: %w", err)
	}

	logrus.Infof("Found %d tenant namespaces for backup", len(namespaces))
	resources.TotalNamespaces = len(namespaces)

	// 2. 导出每个命名空间的资源
	for _, ns := range namespaces {
		logrus.Infof("Exporting resources from namespace: %s", ns)
		nsRes, err := e.exportNamespaceResources(ns)
		if err != nil {
			logrus.Errorf("Failed to export namespace %s: %v", ns, err)
			// 继续处理其他命名空间，不中断整个备份
			continue
		}
		resources.NamespaceResources[ns] = nsRes
		logrus.Infof("Exported namespace %s: %d deployments, %d statefulsets, %d services, %d pvcs",
			ns, len(nsRes.Deployments), len(nsRes.StatefulSets), len(nsRes.Services), len(nsRes.PVCs))
	}

	// 4. 导出全局 PV（只导出与已备份的 PVC 相关的 PV）
	pvs, err := e.exportRelatedPVs(resources)
	if err != nil {
		logrus.Warnf("Failed to export PVs: %v", err)
	} else {
		resources.PVs = pvs
		logrus.Infof("Exported %d PVs", len(pvs))
	}

	logrus.Info("K8s resources export V2 completed")
	return resources, nil
}

// getTenantNamespaces 从 tenant_info 表获取租户命名空间
func (e *K8sExporterV2) getTenantNamespaces() ([]string, error) {
	// 如果没有 Region DB，返回空列表
	if e.regionDB == nil {
		logrus.Warn("Region DB not available, skipping tenant namespace query")
		return []string{}, nil
	}

	var tenants []struct {
		Namespace string `gorm:"column:namespace"`
	}

	// 从 tenant_info 表查询所有租户的命名空间
	if err := e.regionDB.Table("tenants").
		Select("namespace").
		Where("namespace IS NOT NULL AND namespace != ''").
		Find(&tenants).Error; err != nil {
		return nil, fmt.Errorf("failed to query tenant namespaces: %w", err)
	}

	namespaces := make([]string, 0, len(tenants))
	for _, t := range tenants {
		namespaces = append(namespaces, t.Namespace)
	}

	logrus.Infof("Found %d tenant namespaces from database", len(namespaces))
	return namespaces, nil
}

// getAllNamespacesFromK8s 从K8s直接获取所有命名空间
func (e *K8sExporterV2) getAllNamespacesFromK8s() ([]string, error) {
	nsList, err := e.client.CoreV1().Namespaces().List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	namespaces := make([]string, 0, len(nsList.Items))
	for _, ns := range nsList.Items {
		namespaces = append(namespaces, ns.Name)
	}

	return namespaces, nil
}

// exportNamespaceResources 导出单个命名空间的所有资源
func (e *K8sExporterV2) exportNamespaceResources(namespace string) (*NamespaceResources, error) {
	nsRes := &NamespaceResources{
		Namespace: namespace,
	}

	// 1. Deployments
	deploys, err := e.exportDeployments(namespace)
	if err != nil {
		logrus.Warnf("Failed to export deployments in %s: %v", namespace, err)
	} else {
		nsRes.Deployments = deploys
	}

	// 2. StatefulSets
	statefulsets, err := e.exportStatefulSets(namespace)
	if err != nil {
		logrus.Warnf("Failed to export statefulsets in %s: %v", namespace, err)
	} else {
		nsRes.StatefulSets = statefulsets
	}

	// 3. DaemonSets
	daemonsets, err := e.exportDaemonSets(namespace)
	if err != nil {
		logrus.Warnf("Failed to export daemonsets in %s: %v", namespace, err)
	} else {
		nsRes.DaemonSets = daemonsets
	}

	// 4. Jobs
	jobs, err := e.exportJobs(namespace)
	if err != nil {
		logrus.Warnf("Failed to export jobs in %s: %v", namespace, err)
	} else {
		nsRes.Jobs = jobs
	}

	// 5. CronJobs
	cronjobs, err := e.exportCronJobs(namespace)
	if err != nil {
		logrus.Warnf("Failed to export cronjobs in %s: %v", namespace, err)
	} else {
		nsRes.CronJobs = cronjobs
	}

	// 6. Services
	services, err := e.exportServices(namespace)
	if err != nil {
		logrus.Warnf("Failed to export services in %s: %v", namespace, err)
	} else {
		nsRes.Services = services
	}

	// 7. ConfigMaps
	configmaps, err := e.exportConfigMaps(namespace)
	if err != nil {
		logrus.Warnf("Failed to export configmaps in %s: %v", namespace, err)
	} else {
		nsRes.ConfigMaps = configmaps
	}

	// 8. Secrets
	secrets, err := e.exportSecrets(namespace)
	if err != nil {
		logrus.Warnf("Failed to export secrets in %s: %v", namespace, err)
	} else {
		nsRes.Secrets = secrets
	}

	// 9. PVCs
	pvcs, err := e.exportPVCs(namespace)
	if err != nil {
		logrus.Warnf("Failed to export pvcs in %s: %v", namespace, err)
	} else {
		nsRes.PVCs = pvcs
	}

	// 10. ApisixRoutes (APISIX Ingress Controller CRD)
	apisixRoutes, err := e.exportApisixRoutes(namespace)
	if err != nil {
		logrus.Warnf("Failed to export ApisixRoutes in %s: %v", namespace, err)
	} else {
		nsRes.ApisixRoutes = apisixRoutes
	}

	// 11. ApisixUpstreams (APISIX Ingress Controller CRD)
	apisixUpstreams, err := e.exportApisixUpstreams(namespace)
	if err != nil {
		logrus.Warnf("Failed to export ApisixUpstreams in %s: %v", namespace, err)
	} else {
		nsRes.ApisixUpstreams = apisixUpstreams
	}

	// 12. ApisixTls (APISIX Ingress Controller CRD)
	apisixTls, err := e.exportApisixTls(namespace)
	if err != nil {
		logrus.Warnf("Failed to export ApisixTls in %s: %v", namespace, err)
	} else {
		nsRes.ApisixTls = apisixTls
	}

	return nsRes, nil
}

// exportDeployments 导出 Deployments
func (e *K8sExporterV2) exportDeployments(namespace string) ([]*appsv1.Deployment, error) {
	list, err := e.client.AppsV1().Deployments(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	deployments := make([]*appsv1.Deployment, 0, len(list.Items))
	for i := range list.Items {
		deploy := e.cleanDeployment(&list.Items[i])
		deployments = append(deployments, deploy)
	}

	return deployments, nil
}

// exportStatefulSets 导出 StatefulSets
func (e *K8sExporterV2) exportStatefulSets(namespace string) ([]*appsv1.StatefulSet, error) {
	list, err := e.client.AppsV1().StatefulSets(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	statefulsets := make([]*appsv1.StatefulSet, 0, len(list.Items))
	for i := range list.Items {
		sts := e.cleanStatefulSet(&list.Items[i])
		statefulsets = append(statefulsets, sts)
	}

	return statefulsets, nil
}

// exportDaemonSets 导出 DaemonSets
func (e *K8sExporterV2) exportDaemonSets(namespace string) ([]*appsv1.DaemonSet, error) {
	list, err := e.client.AppsV1().DaemonSets(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	daemonsets := make([]*appsv1.DaemonSet, 0, len(list.Items))
	for i := range list.Items {
		ds := e.cleanDaemonSet(&list.Items[i])
		daemonsets = append(daemonsets, ds)
	}

	return daemonsets, nil
}

// exportJobs 导出 Jobs
func (e *K8sExporterV2) exportJobs(namespace string) ([]*batchv1.Job, error) {
	list, err := e.client.BatchV1().Jobs(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	jobs := make([]*batchv1.Job, 0, len(list.Items))
	for i := range list.Items {
		job := e.cleanJob(&list.Items[i])
		jobs = append(jobs, job)
	}

	return jobs, nil
}

// exportCronJobs 导出 CronJobs
func (e *K8sExporterV2) exportCronJobs(namespace string) ([]*batchv1.CronJob, error) {
	list, err := e.client.BatchV1().CronJobs(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	cronjobs := make([]*batchv1.CronJob, 0, len(list.Items))
	for i := range list.Items {
		cj := e.cleanCronJob(&list.Items[i])
		cronjobs = append(cronjobs, cj)
	}

	return cronjobs, nil
}

// exportServices 导出 Services
func (e *K8sExporterV2) exportServices(namespace string) ([]*corev1.Service, error) {
	list, err := e.client.CoreV1().Services(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	services := make([]*corev1.Service, 0, len(list.Items))
	for i := range list.Items {
		svc := e.cleanService(&list.Items[i])
		services = append(services, svc)
	}

	return services, nil
}

// exportConfigMaps 导出 ConfigMaps
func (e *K8sExporterV2) exportConfigMaps(namespace string) ([]*corev1.ConfigMap, error) {
	list, err := e.client.CoreV1().ConfigMaps(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	configmaps := make([]*corev1.ConfigMap, 0, len(list.Items))
	for i := range list.Items {
		cm := e.cleanConfigMap(&list.Items[i])
		configmaps = append(configmaps, cm)
	}

	return configmaps, nil
}

// exportSecrets 导出 Secrets
func (e *K8sExporterV2) exportSecrets(namespace string) ([]*corev1.Secret, error) {
	list, err := e.client.CoreV1().Secrets(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	secrets := make([]*corev1.Secret, 0, len(list.Items))
	for i := range list.Items {
		// 跳过 ServiceAccount token secrets
		if list.Items[i].Type == corev1.SecretTypeServiceAccountToken {
			continue
		}
		secret := e.cleanSecret(&list.Items[i])
		secrets = append(secrets, secret)
	}

	return secrets, nil
}

// exportPVCs 导出 PVCs
func (e *K8sExporterV2) exportPVCs(namespace string) ([]*corev1.PersistentVolumeClaim, error) {
	list, err := e.client.CoreV1().PersistentVolumeClaims(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}

	pvcs := make([]*corev1.PersistentVolumeClaim, 0, len(list.Items))
	for i := range list.Items {
		pvc := e.cleanPVC(&list.Items[i])
		pvcs = append(pvcs, pvc)
	}

	return pvcs, nil
}

// exportRelatedPVs 导出与已备份PVC相关的PV
func (e *K8sExporterV2) exportRelatedPVs(resources *K8sResourcesV2) ([]*corev1.PersistentVolume, error) {
	pvMap := make(map[string]*corev1.PersistentVolume)

	// 遍历所有命名空间的PVC，收集相关的PV
	for _, nsRes := range resources.NamespaceResources {
		for _, pvc := range nsRes.PVCs {
			pvName := pvc.Spec.VolumeName
			if pvName == "" {
				continue
			}

			if _, exists := pvMap[pvName]; exists {
				continue
			}

			pv, err := e.client.CoreV1().PersistentVolumes().Get(e.ctx, pvName, metav1.GetOptions{})
			if err != nil {
				logrus.Warnf("Failed to get PV %s: %v", pvName, err)
				continue
			}

			cleanedPV := e.cleanPV(pv)
			pvMap[pvName] = cleanedPV
		}
	}

	pvs := make([]*corev1.PersistentVolume, 0, len(pvMap))
	for _, pv := range pvMap {
		pvs = append(pvs, pv)
	}

	return pvs, nil
}

// 清理方法：移除K8s自动生成的字段

func (e *K8sExporterV2) cleanDeployment(deploy *appsv1.Deployment) *appsv1.Deployment {
	cleaned := deploy.DeepCopy()
	cleaned.APIVersion = "apps/v1"
	cleaned.Kind = "Deployment"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = appsv1.DeploymentStatus{}
	return cleaned
}

func (e *K8sExporterV2) cleanStatefulSet(sts *appsv1.StatefulSet) *appsv1.StatefulSet {
	cleaned := sts.DeepCopy()
	cleaned.APIVersion = "apps/v1"
	cleaned.Kind = "StatefulSet"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = appsv1.StatefulSetStatus{}
	return cleaned
}

func (e *K8sExporterV2) cleanDaemonSet(ds *appsv1.DaemonSet) *appsv1.DaemonSet {
	cleaned := ds.DeepCopy()
	cleaned.APIVersion = "apps/v1"
	cleaned.Kind = "DaemonSet"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = appsv1.DaemonSetStatus{}
	return cleaned
}

func (e *K8sExporterV2) cleanJob(job *batchv1.Job) *batchv1.Job {
	cleaned := job.DeepCopy()
	cleaned.APIVersion = "batch/v1"
	cleaned.Kind = "Job"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = batchv1.JobStatus{}
	// 清理 Job 特定字段
	cleaned.Spec.Selector = nil
	return cleaned
}

func (e *K8sExporterV2) cleanCronJob(cj *batchv1.CronJob) *batchv1.CronJob {
	cleaned := cj.DeepCopy()
	cleaned.APIVersion = "batch/v1"
	cleaned.Kind = "CronJob"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = batchv1.CronJobStatus{}
	return cleaned
}

func (e *K8sExporterV2) cleanService(svc *corev1.Service) *corev1.Service {
	cleaned := svc.DeepCopy()
	cleaned.APIVersion = "v1"
	cleaned.Kind = "Service"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = corev1.ServiceStatus{}
	// 清理 ClusterIP（让K8s重新分配）
	if cleaned.Spec.ClusterIP != "None" {
		cleaned.Spec.ClusterIP = ""
	}
	cleaned.Spec.ClusterIPs = nil
	return cleaned
}

func (e *K8sExporterV2) cleanConfigMap(cm *corev1.ConfigMap) *corev1.ConfigMap {
	cleaned := cm.DeepCopy()
	cleaned.APIVersion = "v1"
	cleaned.Kind = "ConfigMap"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	return cleaned
}

func (e *K8sExporterV2) cleanSecret(secret *corev1.Secret) *corev1.Secret {
	cleaned := secret.DeepCopy()
	cleaned.APIVersion = "v1"
	cleaned.Kind = "Secret"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	return cleaned
}

func (e *K8sExporterV2) cleanPVC(pvc *corev1.PersistentVolumeClaim) *corev1.PersistentVolumeClaim {
	cleaned := pvc.DeepCopy()
	cleaned.APIVersion = "v1"
	cleaned.Kind = "PersistentVolumeClaim"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = corev1.PersistentVolumeClaimStatus{}

	// 清理 annotations 中的动态字段
	if cleaned.Annotations != nil {
		delete(cleaned.Annotations, "pv.kubernetes.io/bind-completed")
		delete(cleaned.Annotations, "pv.kubernetes.io/bound-by-controller")
		delete(cleaned.Annotations, "volume.beta.kubernetes.io/storage-provisioner")
		delete(cleaned.Annotations, "volume.kubernetes.io/storage-provisioner")
	}

	return cleaned
}

func (e *K8sExporterV2) cleanPV(pv *corev1.PersistentVolume) *corev1.PersistentVolume {
	cleaned := pv.DeepCopy()
	cleaned.APIVersion = "v1"
	cleaned.Kind = "PersistentVolume"
	e.cleanObjectMeta(&cleaned.ObjectMeta)
	cleaned.Status = corev1.PersistentVolumeStatus{}
	cleaned.Spec.ClaimRef = nil // 清除 ClaimRef，让 K8s 重新绑定

	// 清理 annotations 中的动态字段
	if cleaned.Annotations != nil {
		delete(cleaned.Annotations, "pv.kubernetes.io/bind-completed")
		delete(cleaned.Annotations, "pv.kubernetes.io/bound-by-controller")
	}

	return cleaned
}

func (e *K8sExporterV2) cleanObjectMeta(meta *metav1.ObjectMeta) {
	meta.ResourceVersion = ""
	meta.UID = ""
	meta.SelfLink = ""
	meta.CreationTimestamp = metav1.Time{}
	meta.Generation = 0
	meta.ManagedFields = nil
	meta.OwnerReferences = nil
}

// ExportToYAMLByNamespace 按命名空间导出为 YAML 文件
// 返回: map[namespace]yamlContent
func (e *K8sExporterV2) ExportToYAMLByNamespace(resources *K8sResourcesV2) (map[string][]byte, error) {
	result := make(map[string][]byte)

	for ns, nsRes := range resources.NamespaceResources {
		yamlBytes, err := e.namespaceResourcesToYAML(nsRes)
		if err != nil {
			logrus.Errorf("Failed to convert namespace %s to YAML: %v", ns, err)
			continue
		}
		result[ns] = yamlBytes
	}

	// 导出全局 PVs 到特殊的 "_global" 命名空间
	if len(resources.PVs) > 0 {
		var pvYAMLs []byte
		for i, pv := range resources.PVs {
			if i > 0 {
				pvYAMLs = append(pvYAMLs, []byte("\n---\n")...)
			}
			pvYAML, err := yaml.Marshal(pv)
			if err != nil {
				logrus.Warnf("Failed to marshal PV %s: %v", pv.Name, err)
				continue
			}
			pvYAMLs = append(pvYAMLs, pvYAML...)
		}
		result["_global"] = pvYAMLs
	}

	return result, nil
}

// namespaceResourcesToYAML 将单个命名空间的资源转换为YAML
func (e *K8sExporterV2) namespaceResourcesToYAML(nsRes *NamespaceResources) ([]byte, error) {
	var yamlBytes []byte
	first := true

	addYAML := func(obj interface{}) error {
		if !first {
			yamlBytes = append(yamlBytes, []byte("\n---\n")...)
		}
		data, err := yaml.Marshal(obj)
		if err != nil {
			return err
		}
		yamlBytes = append(yamlBytes, data...)
		first = false
		return nil
	}

	// 按照依赖顺序导出资源
	// 1. ConfigMaps 和 Secrets (先创建，因为可能被其他资源引用)
	for _, cm := range nsRes.ConfigMaps {
		if err := addYAML(cm); err != nil {
			return nil, err
		}
	}
	for _, secret := range nsRes.Secrets {
		if err := addYAML(secret); err != nil {
			return nil, err
		}
	}

	// 2. PVCs (在工作负载之前创建)
	for _, pvc := range nsRes.PVCs {
		if err := addYAML(pvc); err != nil {
			return nil, err
		}
	}

	// 3. Services
	for _, svc := range nsRes.Services {
		if err := addYAML(svc); err != nil {
			return nil, err
		}
	}

	// 4. 工作负载资源
	for _, deploy := range nsRes.Deployments {
		if err := addYAML(deploy); err != nil {
			return nil, err
		}
	}
	for _, sts := range nsRes.StatefulSets {
		if err := addYAML(sts); err != nil {
			return nil, err
		}
	}
	for _, ds := range nsRes.DaemonSets {
		if err := addYAML(ds); err != nil {
			return nil, err
		}
	}
	for _, job := range nsRes.Jobs {
		if err := addYAML(job); err != nil {
			return nil, err
		}
	}
	for _, cj := range nsRes.CronJobs {
		if err := addYAML(cj); err != nil {
			return nil, err
		}
	}

	// 5. APISIX CRDs (在工作负载资源之后)
	for _, ar := range nsRes.ApisixRoutes {
		if err := addYAML(ar); err != nil {
			return nil, err
		}
	}
	for _, au := range nsRes.ApisixUpstreams {
		if err := addYAML(au); err != nil {
			return nil, err
		}
	}
	for _, at := range nsRes.ApisixTls {
		if err := addYAML(at); err != nil {
			return nil, err
		}
	}

	return yamlBytes, nil
}

// K8sExportStatsV2 K8s资源导出统计 V2
type K8sExportStatsV2 struct {
	NamespaceCount      int `json:"namespace_count"`
	DeploymentCount     int `json:"deployment_count"`
	StatefulSetCount    int `json:"statefulset_count"`
	DaemonSetCount      int `json:"daemonset_count"`
	JobCount            int `json:"job_count"`
	CronJobCount        int `json:"cronjob_count"`
	ServiceCount        int `json:"service_count"`
	ConfigMapCount      int `json:"configmap_count"`
	SecretCount         int `json:"secret_count"`
	PVCCount            int `json:"pvc_count"`
	PVCount             int `json:"pv_count"`
	ApisixRouteCount    int `json:"apisix_route_count"`
	ApisixUpstreamCount int `json:"apisix_upstream_count"`
	ApisixTlsCount      int `json:"apisix_tls_count"`
}

// GetExportStats 获取导出统计信息
func (resources *K8sResourcesV2) GetExportStats() *K8sExportStatsV2 {
	stats := &K8sExportStatsV2{
		NamespaceCount: resources.TotalNamespaces,
		PVCount:        len(resources.PVs),
	}

	for _, nsRes := range resources.NamespaceResources {
		stats.DeploymentCount += len(nsRes.Deployments)
		stats.StatefulSetCount += len(nsRes.StatefulSets)
		stats.DaemonSetCount += len(nsRes.DaemonSets)
		stats.JobCount += len(nsRes.Jobs)
		stats.CronJobCount += len(nsRes.CronJobs)
		stats.ServiceCount += len(nsRes.Services)
		stats.ConfigMapCount += len(nsRes.ConfigMaps)
		stats.SecretCount += len(nsRes.Secrets)
		stats.PVCCount += len(nsRes.PVCs)
		stats.ApisixRouteCount += len(nsRes.ApisixRoutes)
		stats.ApisixUpstreamCount += len(nsRes.ApisixUpstreams)
		stats.ApisixTlsCount += len(nsRes.ApisixTls)
	}

	return stats
}

// ExportSummary 生成导出摘要
func (resources *K8sResourcesV2) ExportSummary() string {
	stats := resources.GetExportStats()
	var sb strings.Builder

	sb.WriteString(fmt.Sprintf("Total Namespaces: %d\n", stats.NamespaceCount))
	sb.WriteString(fmt.Sprintf("  - Deployments: %d\n", stats.DeploymentCount))
	sb.WriteString(fmt.Sprintf("  - StatefulSets: %d\n", stats.StatefulSetCount))
	sb.WriteString(fmt.Sprintf("  - DaemonSets: %d\n", stats.DaemonSetCount))
	sb.WriteString(fmt.Sprintf("  - Jobs: %d\n", stats.JobCount))
	sb.WriteString(fmt.Sprintf("  - CronJobs: %d\n", stats.CronJobCount))
	sb.WriteString(fmt.Sprintf("  - Services: %d\n", stats.ServiceCount))
	sb.WriteString(fmt.Sprintf("  - ConfigMaps: %d\n", stats.ConfigMapCount))
	sb.WriteString(fmt.Sprintf("  - Secrets: %d\n", stats.SecretCount))
	sb.WriteString(fmt.Sprintf("  - PVCs: %d\n", stats.PVCCount))
	sb.WriteString(fmt.Sprintf("  - PVs: %d\n", stats.PVCount))
	sb.WriteString(fmt.Sprintf("  - ApisixRoutes: %d\n", stats.ApisixRouteCount))
	sb.WriteString(fmt.Sprintf("  - ApisixUpstreams: %d\n", stats.ApisixUpstreamCount))
	sb.WriteString(fmt.Sprintf("  - ApisixTls: %d\n", stats.ApisixTlsCount))

	return sb.String()
}

// exportApisixRoutes 导出 ApisixRoute CRD
func (e *K8sExporterV2) exportApisixRoutes(namespace string) ([]*unstructured.Unstructured, error) {
	gvr := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "apisixroutes",
	}

	list, err := e.dynamicClient.Resource(gvr).Namespace(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		// 如果 CRD 不存在，返回空列表而不是错误
		logrus.Debugf("ApisixRoute CRD not found or error listing in %s: %v", namespace, err)
		return nil, nil
	}

	result := make([]*unstructured.Unstructured, 0, len(list.Items))
	for i := range list.Items {
		item := list.Items[i].DeepCopy()
		cleanK8sMetadata(item)
		result = append(result, item)
	}

	return result, nil
}

// exportApisixUpstreams 导出 ApisixUpstream CRD
func (e *K8sExporterV2) exportApisixUpstreams(namespace string) ([]*unstructured.Unstructured, error) {
	gvr := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "apisixupstreams",
	}

	list, err := e.dynamicClient.Resource(gvr).Namespace(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		logrus.Debugf("ApisixUpstream CRD not found or error listing in %s: %v", namespace, err)
		return nil, nil
	}

	result := make([]*unstructured.Unstructured, 0, len(list.Items))
	for i := range list.Items {
		item := list.Items[i].DeepCopy()
		cleanK8sMetadata(item)
		result = append(result, item)
	}

	return result, nil
}

// exportApisixTls 导出 ApisixTls CRD
func (e *K8sExporterV2) exportApisixTls(namespace string) ([]*unstructured.Unstructured, error) {
	gvr := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "apisixtlses",
	}

	list, err := e.dynamicClient.Resource(gvr).Namespace(namespace).List(e.ctx, metav1.ListOptions{})
	if err != nil {
		logrus.Debugf("ApisixTls CRD not found or error listing in %s: %v", namespace, err)
		return nil, nil
	}

	result := make([]*unstructured.Unstructured, 0, len(list.Items))
	for i := range list.Items {
		item := list.Items[i].DeepCopy()
		cleanK8sMetadata(item)
		result = append(result, item)
	}

	return result, nil
}

// cleanK8sMetadata 清理 unstructured 对象的 K8s 元数据
func cleanK8sMetadata(obj *unstructured.Unstructured) {
	// 清理 metadata 字段
	metadata, found, _ := unstructured.NestedMap(obj.Object, "metadata")
	if !found {
		return
	}

	// 删除不需要的字段
	delete(metadata, "resourceVersion")
	delete(metadata, "uid")
	delete(metadata, "selfLink")
	delete(metadata, "creationTimestamp")
	delete(metadata, "generation")
	delete(metadata, "managedFields")
	delete(metadata, "ownerReferences")

	_ = unstructured.SetNestedMap(obj.Object, metadata, "metadata")

	// 删除 status 字段
	delete(obj.Object, "status")
}
