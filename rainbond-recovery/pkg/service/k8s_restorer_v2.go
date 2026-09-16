package service

import (
	"context"
	"fmt"
	"time"

	"github.com/goodrain/rainbond-recovery/pkg/config"
	"github.com/sirupsen/logrus"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"
)

// K8sRestorerV2 K8s资源恢复器 V2版本
// 支持全量覆盖恢复
type K8sRestorerV2 struct {
	client        *kubernetes.Clientset
	dynamicClient dynamic.Interface
	ctx           context.Context
	config        *config.K8sConfig
}

// NewK8sRestorerV2 创建 K8s 资源恢复器 V2
func NewK8sRestorerV2(kubeconfigPath string, cfg *config.K8sConfig) (*K8sRestorerV2, error) {
	var restConfig *rest.Config
	var err error

	if kubeconfigPath == "" {
		// 使用 InClusterConfig
		restConfig, err = rest.InClusterConfig()
		if err != nil {
			return nil, fmt.Errorf("failed to get in-cluster config: %w", err)
		}
		logrus.Info("Using in-cluster K8s config for restore")
	} else {
		// 使用指定的 kubeconfig 文件
		restConfig, err = clientcmd.BuildConfigFromFlags("", kubeconfigPath)
		if err != nil {
			return nil, fmt.Errorf("failed to build kubeconfig: %w", err)
		}
		logrus.Infof("Using kubeconfig from: %s for restore", kubeconfigPath)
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

	return &K8sRestorerV2{
		client:        clientset,
		dynamicClient: dynamicClient,
		ctx:           context.Background(),
		config:        cfg,
	}, nil
}

// K8sRestoreOptionsV2 K8s资源恢复选项 V2
type K8sRestoreOptionsV2 struct {
	// FullOverwrite 是否全量覆盖（删除命名空间所有资源后重建）
	FullOverwrite bool
	// DryRun 是否只是模拟运行
	DryRun bool
	// DeleteTimeout 删除资源的超时时间
	DeleteTimeout time.Duration
	// ExcludeNamespaces 需要排除的命名空间列表（不进行恢复）
	ExcludeNamespaces []string
}

// K8sRestoreResultV2 K8s资源恢复结果 V2
type K8sRestoreResultV2 struct {
	// NamespacesProcessed 处理的命名空间列表
	NamespacesProcessed []string
	// NamespacesSkipped 跳过的命名空间列表
	NamespacesSkipped []string
	// ResourcesDeleted 删除的资源统计
	ResourcesDeleted map[string]int // key: 资源类型，value: 数量
	// ResourcesCreated 创建的资源统计
	ResourcesCreated map[string]int
	// Warnings 警告信息
	Warnings []string
	// Errors 错误信息
	Errors []string
	// TotalDuration 总耗时
	TotalDuration time.Duration
}

// RestoreResources 恢复 K8s 资源
func (r *K8sRestorerV2) RestoreResources(resources *K8sResourcesV2, opts *K8sRestoreOptionsV2) (*K8sRestoreResultV2, error) {
	startTime := time.Now()
	logrus.Info("Starting K8s resources restore V2...")

	if opts == nil {
		opts = &K8sRestoreOptionsV2{
			FullOverwrite: true,
			DryRun:        false,
			DeleteTimeout: 5 * time.Minute,
		}
	}

	result := &K8sRestoreResultV2{
		NamespacesProcessed: []string{},
		NamespacesSkipped:   []string{},
		ResourcesDeleted:    make(map[string]int),
		ResourcesCreated:    make(map[string]int),
		Warnings:            []string{},
		Errors:              []string{},
	}

	// 1. 先恢复全局 PVs
	if len(resources.PVs) > 0 {
		logrus.Infof("Restoring %d global PVs...", len(resources.PVs))
		for _, pv := range resources.PVs {
			if err := r.restorePV(pv, opts, result); err != nil {
				msg := fmt.Sprintf("Failed to restore PV %s: %v", pv.Name, err)
				logrus.Error(msg)
				result.Errors = append(result.Errors, msg)
			}
		}
	}

	// 2. 按命名空间恢复资源
	for ns, nsRes := range resources.NamespaceResources {
		// 检查是否在排除列表中
		if r.isExcludedNamespace(ns, opts.ExcludeNamespaces) {
			logrus.Warnf("Skipping excluded namespace: %s", ns)
			result.NamespacesSkipped = append(result.NamespacesSkipped, ns)
			continue
		}

		logrus.Infof("Restoring namespace: %s", ns)

		// 确保命名空间存在
		if err := r.ensureNamespace(ns, opts.DryRun); err != nil {
			msg := fmt.Sprintf("Failed to ensure namespace %s: %v", ns, err)
			logrus.Error(msg)
			result.Errors = append(result.Errors, msg)
			continue
		}

		// 全量覆盖：删除命名空间下所有资源
		if opts.FullOverwrite {
			logrus.Infof("Full overwrite mode: deleting all resources in namespace %s", ns)
			if err := r.deleteAllResourcesInNamespace(ns, opts, result); err != nil {
				msg := fmt.Sprintf("Failed to delete resources in namespace %s: %v", ns, err)
				logrus.Warn(msg)
				result.Warnings = append(result.Warnings, msg)
				// 继续恢复，即使删除失败
			}
		}

		// 恢复命名空间的资源
		if err := r.restoreNamespaceResources(ns, nsRes, opts, result); err != nil {
			msg := fmt.Sprintf("Failed to restore namespace %s: %v", ns, err)
			logrus.Error(msg)
			result.Errors = append(result.Errors, msg)
			continue
		}

		result.NamespacesProcessed = append(result.NamespacesProcessed, ns)
		logrus.Infof("Successfully restored namespace: %s", ns)
	}

	result.TotalDuration = time.Since(startTime)
	logrus.Infof("K8s resources restore V2 completed in %v", result.TotalDuration)
	return result, nil
}

// ensureNamespace 确保命名空间存在
func (r *K8sRestorerV2) ensureNamespace(name string, dryRun bool) error {
	_, err := r.client.CoreV1().Namespaces().Get(r.ctx, name, metav1.GetOptions{})
	if err == nil {
		return nil
	}

	if !errors.IsNotFound(err) {
		return fmt.Errorf("failed to check namespace: %w", err)
	}

	// 命名空间不存在，创建它
	if dryRun {
		logrus.Infof("[DryRun] Would create namespace: %s", name)
		return nil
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
	if err != nil && !errors.IsAlreadyExists(err) {
		return fmt.Errorf("failed to create namespace: %w", err)
	}

	logrus.Infof("Created namespace: %s", name)
	return nil
}

// deleteAllResourcesInNamespace 删除命名空间下的所有资源
func (r *K8sRestorerV2) deleteAllResourcesInNamespace(namespace string, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would delete all resources in namespace: %s", namespace)
		return nil
	}

	deletePolicy := metav1.DeletePropagationForeground
	deleteOpts := metav1.DeleteOptions{
		PropagationPolicy: &deletePolicy,
	}

	// 删除工作负载资源（按逆序删除）
	// 1. CronJobs
	if err := r.client.BatchV1().CronJobs(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete CronJobs in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["CronJob"]++
	}

	// 2. Jobs
	if err := r.client.BatchV1().Jobs(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete Jobs in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["Job"]++
	}

	// 3. DaemonSets
	if err := r.client.AppsV1().DaemonSets(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete DaemonSets in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["DaemonSet"]++
	}

	// 4. StatefulSets
	if err := r.client.AppsV1().StatefulSets(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete StatefulSets in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["StatefulSet"]++
	}

	// 5. Deployments
	if err := r.client.AppsV1().Deployments(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete Deployments in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["Deployment"]++
	}

	// 5.5 APISIX CRDs (在工作负载之后删除)
	r.deleteApisixCRDs(namespace, deleteOpts, result)

	// 6. Services (Service 没有 DeleteCollection，需要逐个删除)
	serviceList, err := r.client.CoreV1().Services(namespace).List(r.ctx, metav1.ListOptions{})
	if err != nil {
		logrus.Warnf("Failed to list Services in %s: %v", namespace, err)
	} else {
		for _, svc := range serviceList.Items {
			// 跳过 kubernetes 默认服务
			if svc.Name == "kubernetes" {
				continue
			}
			if err := r.client.CoreV1().Services(namespace).Delete(r.ctx, svc.Name, deleteOpts); err != nil {
				logrus.Warnf("Failed to delete Service %s in %s: %v", svc.Name, namespace, err)
			} else {
				result.ResourcesDeleted["Service"]++
			}
		}
	}

	// 7. PVCs - 不删除 PVC，保留持久化数据
	// 注释：PVC 在恢复时只创建不存在的，存在的会被覆盖（先删除再创建）
	logrus.Infof("Skipping PVC deletion in namespace %s to preserve data", namespace)

	// 8. ConfigMaps
	if err := r.client.CoreV1().ConfigMaps(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete ConfigMaps in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["ConfigMap"]++
	}

	// 9. Secrets
	if err := r.client.CoreV1().Secrets(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Warnf("Failed to delete Secrets in %s: %v", namespace, err)
	} else {
		result.ResourcesDeleted["Secret"]++
	}

	// 等待资源删除完成
	logrus.Infof("Waiting for resources in namespace %s to be deleted...", namespace)
	time.Sleep(5 * time.Second) // 给一些时间让资源开始删除

	// 检查 Pods 是否都已删除
	maxWait := opts.DeleteTimeout
	interval := 5 * time.Second
	elapsed := time.Duration(0)

	for elapsed < maxWait {
		pods, err := r.client.CoreV1().Pods(namespace).List(r.ctx, metav1.ListOptions{})
		if err != nil {
			return fmt.Errorf("failed to list pods: %w", err)
		}

		if len(pods.Items) == 0 {
			logrus.Infof("All pods in namespace %s have been deleted", namespace)
			break
		}

		logrus.Infof("Waiting for %d pods to be deleted in namespace %s...", len(pods.Items), namespace)
		time.Sleep(interval)
		elapsed += interval
	}

	if elapsed >= maxWait {
		logrus.Warnf("Timeout waiting for pods deletion in namespace %s", namespace)
	}

	return nil
}

// restoreNamespaceResources 恢复命名空间的资源
func (r *K8sRestorerV2) restoreNamespaceResources(namespace string, nsRes *NamespaceResources, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	// 按依赖顺序创建资源

	// 1. ConfigMaps
	for _, cm := range nsRes.ConfigMaps {
		if err := r.restoreConfigMap(cm, opts, result); err != nil {
			logrus.Warnf("Failed to restore ConfigMap %s/%s: %v", namespace, cm.Name, err)
		}
	}

	// 2. Secrets
	for _, secret := range nsRes.Secrets {
		if err := r.restoreSecret(secret, opts, result); err != nil {
			logrus.Warnf("Failed to restore Secret %s/%s: %v", namespace, secret.Name, err)
		}
	}

	// 3. PVCs
	for _, pvc := range nsRes.PVCs {
		if err := r.restorePVC(pvc, opts, result); err != nil {
			logrus.Warnf("Failed to restore PVC %s/%s: %v", namespace, pvc.Name, err)
		}
	}

	// 等待 PVCs 绑定
	if len(nsRes.PVCs) > 0 && !opts.DryRun {
		logrus.Infof("Waiting for PVCs to be bound in namespace %s...", namespace)
		time.Sleep(10 * time.Second)
	}

	// 4. Services
	for _, svc := range nsRes.Services {
		if err := r.restoreService(svc, opts, result); err != nil {
			logrus.Warnf("Failed to restore Service %s/%s: %v", namespace, svc.Name, err)
		}
	}

	// 5. Deployments
	for _, deploy := range nsRes.Deployments {
		if err := r.restoreDeployment(deploy, opts, result); err != nil {
			logrus.Warnf("Failed to restore Deployment %s/%s: %v", namespace, deploy.Name, err)
		}
	}

	// 6. StatefulSets
	for _, sts := range nsRes.StatefulSets {
		if err := r.restoreStatefulSet(sts, opts, result); err != nil {
			logrus.Warnf("Failed to restore StatefulSet %s/%s: %v", namespace, sts.Name, err)
		}
	}

	// 7. DaemonSets
	for _, ds := range nsRes.DaemonSets {
		if err := r.restoreDaemonSet(ds, opts, result); err != nil {
			logrus.Warnf("Failed to restore DaemonSet %s/%s: %v", namespace, ds.Name, err)
		}
	}

	// 8. Jobs
	for _, job := range nsRes.Jobs {
		if err := r.restoreJob(job, opts, result); err != nil {
			logrus.Warnf("Failed to restore Job %s/%s: %v", namespace, job.Name, err)
		}
	}

	// 9. CronJobs
	for _, cj := range nsRes.CronJobs {
		if err := r.restoreCronJob(cj, opts, result); err != nil {
			logrus.Warnf("Failed to restore CronJob %s/%s: %v", namespace, cj.Name, err)
		}
	}

	// 10. APISIX CRDs (在工作负载资源之后)
	for _, ar := range nsRes.ApisixRoutes {
		if err := r.restoreApisixCRD(ar, "ApisixRoute", opts, result); err != nil {
			logrus.Warnf("Failed to restore ApisixRoute %s/%s: %v", namespace, ar.GetName(), err)
		}
	}
	for _, au := range nsRes.ApisixUpstreams {
		if err := r.restoreApisixCRD(au, "ApisixUpstream", opts, result); err != nil {
			logrus.Warnf("Failed to restore ApisixUpstream %s/%s: %v", namespace, au.GetName(), err)
		}
	}
	for _, at := range nsRes.ApisixTls {
		if err := r.restoreApisixCRD(at, "ApisixTls", opts, result); err != nil {
			logrus.Warnf("Failed to restore ApisixTls %s/%s: %v", namespace, at.GetName(), err)
		}
	}

	return nil
}

// 恢复各种资源的方法

func (r *K8sRestorerV2) restoreDeployment(deploy *appsv1.Deployment, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create Deployment: %s/%s", deploy.Namespace, deploy.Name)
		return nil
	}

	_, err := r.client.AppsV1().Deployments(deploy.Namespace).Create(r.ctx, deploy, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("Deployment %s/%s already exists, skipping", deploy.Namespace, deploy.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["Deployment"]++
	return nil
}

func (r *K8sRestorerV2) restoreStatefulSet(sts *appsv1.StatefulSet, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create StatefulSet: %s/%s", sts.Namespace, sts.Name)
		return nil
	}

	_, err := r.client.AppsV1().StatefulSets(sts.Namespace).Create(r.ctx, sts, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("StatefulSet %s/%s already exists, skipping", sts.Namespace, sts.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["StatefulSet"]++
	return nil
}

func (r *K8sRestorerV2) restoreDaemonSet(ds *appsv1.DaemonSet, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create DaemonSet: %s/%s", ds.Namespace, ds.Name)
		return nil
	}

	_, err := r.client.AppsV1().DaemonSets(ds.Namespace).Create(r.ctx, ds, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("DaemonSet %s/%s already exists, skipping", ds.Namespace, ds.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["DaemonSet"]++
	return nil
}

func (r *K8sRestorerV2) restoreJob(job *batchv1.Job, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create Job: %s/%s", job.Namespace, job.Name)
		return nil
	}

	_, err := r.client.BatchV1().Jobs(job.Namespace).Create(r.ctx, job, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("Job %s/%s already exists, skipping", job.Namespace, job.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["Job"]++
	return nil
}

func (r *K8sRestorerV2) restoreCronJob(cj *batchv1.CronJob, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create CronJob: %s/%s", cj.Namespace, cj.Name)
		return nil
	}

	_, err := r.client.BatchV1().CronJobs(cj.Namespace).Create(r.ctx, cj, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("CronJob %s/%s already exists, skipping", cj.Namespace, cj.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["CronJob"]++
	return nil
}

func (r *K8sRestorerV2) restoreService(svc *corev1.Service, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create Service: %s/%s", svc.Namespace, svc.Name)
		return nil
	}

	_, err := r.client.CoreV1().Services(svc.Namespace).Create(r.ctx, svc, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("Service %s/%s already exists, skipping", svc.Namespace, svc.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["Service"]++
	return nil
}

func (r *K8sRestorerV2) restoreConfigMap(cm *corev1.ConfigMap, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create ConfigMap: %s/%s", cm.Namespace, cm.Name)
		return nil
	}

	_, err := r.client.CoreV1().ConfigMaps(cm.Namespace).Create(r.ctx, cm, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("ConfigMap %s/%s already exists, skipping", cm.Namespace, cm.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["ConfigMap"]++
	return nil
}

func (r *K8sRestorerV2) restoreSecret(secret *corev1.Secret, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create Secret: %s/%s", secret.Namespace, secret.Name)
		return nil
	}

	_, err := r.client.CoreV1().Secrets(secret.Namespace).Create(r.ctx, secret, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("Secret %s/%s already exists, skipping", secret.Namespace, secret.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["Secret"]++
	return nil
}

func (r *K8sRestorerV2) restorePVC(pvc *corev1.PersistentVolumeClaim, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create/update PVC: %s/%s", pvc.Namespace, pvc.Name)
		return nil
	}

	// 清理 VolumeName，让 K8s 重新绑定
	pvc.Spec.VolumeName = ""

	// 检查 PVC 是否已存在
	existingPVC, err := r.client.CoreV1().PersistentVolumeClaims(pvc.Namespace).Get(r.ctx, pvc.Name, metav1.GetOptions{})
	if err == nil {
		// PVC 已存在，更新它
		logrus.Infof("PVC %s/%s already exists, updating", pvc.Namespace, pvc.Name)

		// 保留原有的 ResourceVersion（Update 需要）
		pvc.ResourceVersion = existingPVC.ResourceVersion
		// 保留原有的 UID
		pvc.UID = existingPVC.UID
		// 保留 ClaimRef（如果已绑定）
		if existingPVC.Spec.VolumeName != "" {
			pvc.Spec.VolumeName = existingPVC.Spec.VolumeName
		}

		_, err = r.client.CoreV1().PersistentVolumeClaims(pvc.Namespace).Update(r.ctx, pvc, metav1.UpdateOptions{})
		if err != nil {
			logrus.Warnf("Failed to update PVC %s/%s: %v, skipping", pvc.Namespace, pvc.Name, err)
			return nil
		}

		result.ResourcesCreated["PVC"]++ // 计数为"处理的PVC"
		logrus.Infof("Successfully updated PVC %s/%s", pvc.Namespace, pvc.Name)
		return nil
	}

	if !errors.IsNotFound(err) {
		return fmt.Errorf("failed to check PVC existence: %w", err)
	}

	// PVC 不存在，创建新的
	_, err = r.client.CoreV1().PersistentVolumeClaims(pvc.Namespace).Create(r.ctx, pvc, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("PVC %s/%s already exists, skipping", pvc.Namespace, pvc.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["PVC"]++
	logrus.Infof("Successfully created PVC %s/%s", pvc.Namespace, pvc.Name)
	return nil
}

func (r *K8sRestorerV2) restorePV(pv *corev1.PersistentVolume, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create/update PV: %s", pv.Name)
		return nil
	}

	// 检查 PV 是否已存在
	existingPV, err := r.client.CoreV1().PersistentVolumes().Get(r.ctx, pv.Name, metav1.GetOptions{})
	if err == nil {
		// PV 已存在，更新它
		logrus.Infof("PV %s already exists, updating", pv.Name)

		// 保留原有的 ResourceVersion（Update 需要）
		pv.ResourceVersion = existingPV.ResourceVersion
		// 保留原有的 UID
		pv.UID = existingPV.UID
		// 保留 ClaimRef（如果已绑定到 PVC）
		if existingPV.Spec.ClaimRef != nil {
			pv.Spec.ClaimRef = existingPV.Spec.ClaimRef
		}

		_, err = r.client.CoreV1().PersistentVolumes().Update(r.ctx, pv, metav1.UpdateOptions{})
		if err != nil {
			logrus.Warnf("Failed to update PV %s: %v, skipping", pv.Name, err)
			return nil
		}

		result.ResourcesCreated["PV"]++ // 计数为"处理的PV"
		logrus.Infof("Successfully updated PV %s", pv.Name)
		return nil
	}

	if !errors.IsNotFound(err) {
		return fmt.Errorf("failed to check PV existence: %w", err)
	}

	// PV 不存在，创建新的
	_, err = r.client.CoreV1().PersistentVolumes().Create(r.ctx, pv, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("PV %s already exists, skipping", pv.Name)
			return nil
		}
		return err
	}

	result.ResourcesCreated["PV"]++
	logrus.Infof("Successfully created PV %s", pv.Name)
	return nil
}

// GetRestoreStats 获取恢复统计信息
func (result *K8sRestoreResultV2) GetRestoreStats() *K8sRestoreStatsV2 {
	stats := &K8sRestoreStatsV2{
		NamespaceProcessed: len(result.NamespacesProcessed),
		NamespaceSkipped:   len(result.NamespacesSkipped),
		TotalDeleted:       0,
		TotalCreated:       0,
		WarningCount:       len(result.Warnings),
		ErrorCount:         len(result.Errors),
		Duration:           result.TotalDuration,
		ResourcesDeleted:   result.ResourcesDeleted,
		ResourcesCreated:   result.ResourcesCreated,
	}

	for _, count := range result.ResourcesDeleted {
		stats.TotalDeleted += count
	}

	for _, count := range result.ResourcesCreated {
		stats.TotalCreated += count
	}

	return stats
}

// K8sRestoreStatsV2 K8s资源恢复统计 V2
type K8sRestoreStatsV2 struct {
	NamespaceProcessed int               `json:"namespace_processed"`
	NamespaceSkipped   int               `json:"namespace_skipped"`
	TotalDeleted       int               `json:"total_deleted"`
	TotalCreated       int               `json:"total_created"`
	WarningCount       int               `json:"warning_count"`
	ErrorCount         int               `json:"error_count"`
	Duration           time.Duration     `json:"duration"`
	ResourcesDeleted   map[string]int    `json:"resources_deleted"`
	ResourcesCreated   map[string]int    `json:"resources_created"`
}

// deleteApisixCRDs 删除 APISIX Ingress Controller 的 CRD 资源
func (r *K8sRestorerV2) deleteApisixCRDs(namespace string, deleteOpts metav1.DeleteOptions, result *K8sRestoreResultV2) {
	// ApisixRoute
	gvrRoute := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "apisixroutes",
	}
	if err := r.dynamicClient.Resource(gvrRoute).Namespace(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Debugf("Failed to delete ApisixRoutes in %s (may not exist): %v", namespace, err)
	} else {
		result.ResourcesDeleted["ApisixRoute"]++
	}

	// ApisixUpstream
	gvrUpstream := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "apisixupstreams",
	}
	if err := r.dynamicClient.Resource(gvrUpstream).Namespace(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Debugf("Failed to delete ApisixUpstreams in %s (may not exist): %v", namespace, err)
	} else {
		result.ResourcesDeleted["ApisixUpstream"]++
	}

	// ApisixTls
	gvrTls := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "apisixtlses",
	}
	if err := r.dynamicClient.Resource(gvrTls).Namespace(namespace).DeleteCollection(r.ctx, deleteOpts, metav1.ListOptions{}); err != nil {
		logrus.Debugf("Failed to delete ApisixTls in %s (may not exist): %v", namespace, err)
	} else {
		result.ResourcesDeleted["ApisixTls"]++
	}
}

// isExcludedNamespace 检查命名空间是否在排除列表中
func (r *K8sRestorerV2) isExcludedNamespace(namespace string, excludeList []string) bool {
	for _, excluded := range excludeList {
		// 跳过空字符串
		if excluded == "" {
			continue
		}
		if namespace == excluded {
			return true
		}
	}
	return false
}

// restoreApisixCRD 恢复 APISIX CRD 资源
func (r *K8sRestorerV2) restoreApisixCRD(obj *unstructured.Unstructured, resourceType string, opts *K8sRestoreOptionsV2, result *K8sRestoreResultV2) error {
	if opts.DryRun {
		logrus.Infof("[DryRun] Would create %s: %s/%s", resourceType, obj.GetNamespace(), obj.GetName())
		return nil
	}

	gvr := schema.GroupVersionResource{
		Group:    "apisix.apache.org",
		Version:  "v2",
		Resource: "",
	}

	switch resourceType {
	case "ApisixRoute":
		gvr.Resource = "apisixroutes"
	case "ApisixUpstream":
		gvr.Resource = "apisixupstreams"
	case "ApisixTls":
		gvr.Resource = "apisixtlses"
	default:
		return fmt.Errorf("unknown APISIX CRD type: %s", resourceType)
	}

	_, err := r.dynamicClient.Resource(gvr).Namespace(obj.GetNamespace()).Create(r.ctx, obj, metav1.CreateOptions{})
	if err != nil {
		if errors.IsAlreadyExists(err) {
			logrus.Debugf("%s %s/%s already exists, skipping", resourceType, obj.GetNamespace(), obj.GetName())
			return nil
		}
		return err
	}

	result.ResourcesCreated[resourceType]++
	return nil
}
