package controllers

import (
	"context"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/log"

	workflowv1alpha1 "github.com/goodrain/rbd-pipeline/operator/api/v1alpha1"
)

// WorkflowReconciler reconciles a Workflow object
type WorkflowReconciler struct {
	client.Client
	Scheme                  *runtime.Scheme
	ExecutorImage           string
	ExecutorImagePullPolicy string
	Namespace               string
	RainbondAPIURL          string // Rainbond API 基础地址
	RainbondAPIToken        string // Rainbond API Token
	LarkAppID               string // 飞书应用 App ID
	LarkAppSecret           string // 飞书应用 App Secret
	LarkApprovalCode        string // 飞书审批定义 Code
	LarkUserID              string // 飞书审批发起人 User ID
}

// +kubebuilder:rbac:groups=workflow.rainbond.io,resources=workflows,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=workflow.rainbond.io,resources=workflows/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=workflow.rainbond.io,resources=workflows/finalizers,verbs=update
// +kubebuilder:rbac:groups=batch,resources=jobs,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups="",resources=pods,verbs=get;list;watch
// +kubebuilder:rbac:groups="",resources=events,verbs=create;patch

// Reconcile is part of the main kubernetes reconciliation loop
func (r *WorkflowReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	// Fetch the Workflow instance
	workflow := &workflowv1alpha1.Workflow{}
	if err := r.Get(ctx, req.NamespacedName, workflow); err != nil {
		if errors.IsNotFound(err) {
			// Workflow was deleted
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	// Check if workflow is already completed
	if workflow.Status.Phase == workflowv1alpha1.PhaseSucceeded ||
		workflow.Status.Phase == workflowv1alpha1.PhaseFailed ||
		workflow.Status.Phase == workflowv1alpha1.PhaseCancelled {
		return ctrl.Result{}, nil
	}

	// Handle cancellation
	if workflow.Spec.Cancelled && workflow.Status.Phase != workflowv1alpha1.PhaseCancelled {
		return r.handleCancel(ctx, workflow)
	}

	// Create executor job if not created yet
	if workflow.Status.Phase == "" || workflow.Status.Phase == workflowv1alpha1.PhasePending {
		return r.createExecutorJob(ctx, workflow)
	}

	// Sync job status
	return r.syncJobStatus(ctx, workflow)
}

// createExecutorJob creates the executor Job for the workflow
func (r *WorkflowReconciler) createExecutorJob(ctx context.Context, workflow *workflowv1alpha1.Workflow) (ctrl.Result, error) {
	logger := log.FromContext(ctx)

	// Job 名称直接使用 Workflow CR 名称（已经包含 workflow-exec- 前缀）
	// 不要重复添加前缀，避免名称过长
	jobName := workflow.Name

	// Check if job already exists
	existingJob := &batchv1.Job{}
	err := r.Get(ctx, types.NamespacedName{Name: jobName, Namespace: workflow.Namespace}, existingJob)
	if err == nil {
		// Job already exists
		logger.Info("Executor job already exists", "job", jobName)
		return ctrl.Result{}, nil
	}

	// 生成短标签值（K8s label 值限制 63 字符）
	// 使用 Workflow UID 的前 8 位作为短标识
	shortLabel := string(workflow.UID[:8])

	// Create the executor job
	job := &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{
			Name:      jobName,
			Namespace: workflow.Namespace,
			Labels: map[string]string{
				"app":         "rbd-pipeline-executor",
				"workflow-id": shortLabel, // 使用短标识符
			},
			OwnerReferences: []metav1.OwnerReference{
				*metav1.NewControllerRef(workflow, workflowv1alpha1.GroupVersion.WithKind("Workflow")),
			},
		},
		Spec: batchv1.JobSpec{
			BackoffLimit: func() *int32 { var i int32 = 0; return &i }(),
			Template: corev1.PodTemplateSpec{
				Spec: corev1.PodSpec{
					RestartPolicy: corev1.RestartPolicyNever,
					Containers: []corev1.Container{
						{
							Name:  "executor",
							Image: r.ExecutorImage,
							Env: []corev1.EnvVar{
								{
									Name:  "WORKFLOW_CR_NAME",
									Value: workflow.Name,
								},
								{
									Name:  "WORKFLOW_CR_NAMESPACE",
									Value: workflow.Namespace,
								},
								{
									Name:  "RAINBOND_API_URL",
									Value: r.RainbondAPIURL,
								},
								{
									Name:  "RAINBOND_API_TOKEN",
									Value: r.RainbondAPIToken,
								},
								{
									Name:  "LARK_APP_ID",
									Value: r.LarkAppID,
								},
								{
									Name:  "LARK_APP_SECRET",
									Value: r.LarkAppSecret,
								},
								{
									Name:  "LARK_APPROVAL_CODE",
									Value: r.LarkApprovalCode,
								},
								{
									Name:  "LARK_USER_ID",
									Value: r.LarkUserID,
								},
							},
							ImagePullPolicy: corev1.PullPolicy(r.ExecutorImagePullPolicy),
						},
					},
				},
			},
		},
	}

	logger.Info("Creating executor job with env vars",
		"job", jobName,
		"lark-app-id", r.LarkAppID != "",
		"lark-approval-code", r.LarkApprovalCode != "",
		"lark-user-id", r.LarkUserID != "")

	if err := r.Create(ctx, job); err != nil {
		logger.Error(err, "Failed to create executor job")
		return ctrl.Result{}, err
	}

	logger.Info("Created executor job", "job", jobName)

	// 清理旧的 Job（保留最近 3 次）
	if err := r.cleanupOldJobs(ctx, workflow); err != nil {
		// 清理失败不影响主流程，仅记录日志
		logger.Error(err, "Failed to cleanup old jobs")
	}

	// Update workflow status to Pending
	workflow.Status.Phase = workflowv1alpha1.PhasePending
	now := metav1.Now()
	workflow.Status.StartTime = &now

	if err := r.Status().Update(ctx, workflow); err != nil {
		return ctrl.Result{}, err
	}

	return ctrl.Result{Requeue: true, RequeueAfter: 5 * time.Second}, nil
}

// syncJobStatus syncs the job status to the workflow status
func (r *WorkflowReconciler) syncJobStatus(ctx context.Context, workflow *workflowv1alpha1.Workflow) (ctrl.Result, error) {
	// Job 名称与 Workflow CR 名称相同
	jobName := workflow.Name
	job := &batchv1.Job{}

	if err := r.Get(ctx, types.NamespacedName{Name: jobName, Namespace: workflow.Namespace}, job); err != nil {
		return ctrl.Result{}, err
	}

	// Check job status
	if job.Status.Succeeded > 0 {
		// Job succeeded
		workflow.Status.Phase = workflowv1alpha1.PhaseSucceeded
		now := metav1.Now()
		workflow.Status.CompletionTime = &now
		if err := r.Status().Update(ctx, workflow); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{}, nil
	}

	if job.Status.Failed > 0 {
		// Job failed
		workflow.Status.Phase = workflowv1alpha1.PhaseFailed
		now := metav1.Now()
		workflow.Status.CompletionTime = &now
		if err := r.Status().Update(ctx, workflow); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{}, nil
	}

	if job.Status.Active > 0 {
		// Job is running
		if workflow.Status.Phase != workflowv1alpha1.PhaseRunning {
			workflow.Status.Phase = workflowv1alpha1.PhaseRunning
			if err := r.Status().Update(ctx, workflow); err != nil {
				return ctrl.Result{}, err
			}
		}
	}

	// Continue watching
	return ctrl.Result{Requeue: true, RequeueAfter: 10 * time.Second}, nil
}

// handleCancel handles workflow cancellation
func (r *WorkflowReconciler) handleCancel(ctx context.Context, workflow *workflowv1alpha1.Workflow) (ctrl.Result, error) {
	logger := log.FromContext(ctx)

	// Job 名称与 Workflow CR 名称相同
	jobName := workflow.Name
	job := &batchv1.Job{}

	// Delete the job if it exists
	if err := r.Get(ctx, types.NamespacedName{Name: jobName, Namespace: workflow.Namespace}, job); err == nil {
		propagationPolicy := metav1.DeletePropagationForeground
		if err := r.Delete(ctx, job, &client.DeleteOptions{PropagationPolicy: &propagationPolicy}); err != nil {
			logger.Error(err, "Failed to delete job")
			return ctrl.Result{}, err
		}
		logger.Info("Deleted executor job for cancellation", "job", jobName)
	}

	// Update workflow status to Cancelled
	workflow.Status.Phase = workflowv1alpha1.PhaseCancelled
	now := metav1.Now()
	workflow.Status.CompletionTime = &now

	if err := r.Status().Update(ctx, workflow); err != nil {
		return ctrl.Result{}, err
	}

	return ctrl.Result{}, nil
}

// cleanupOldJobs 清理同一模板的旧 Job，只保留最近 3 次
// Workflow CR 名称格式：wf-{8位uuid}-{timestamp}
// 通过前缀匹配找到同一模板的所有 Job
func (r *WorkflowReconciler) cleanupOldJobs(ctx context.Context, workflow *workflowv1alpha1.Workflow) error {
	logger := log.FromContext(ctx)

	// 从 Workflow CR 名称提取模板前缀（wf-{8位uuid}）
	// 示例：wf-c94d5555-20260126-150405 -> wf-c94d5555
	crName := workflow.Name
	if len(crName) < 12 { // wf-{8位} 至少 12 个字符
		return nil
	}
	templatePrefix := crName[:12] // wf-{8位uuid}

	// 列出所有匹配的 Job
	jobList := &batchv1.JobList{}
	if err := r.List(ctx, jobList, client.InNamespace(workflow.Namespace)); err != nil {
		return err
	}

	// 过滤出同一模板的 Job
	var templateJobs []batchv1.Job
	for _, job := range jobList.Items {
		if len(job.Name) >= 12 && job.Name[:12] == templatePrefix {
			templateJobs = append(templateJobs, job)
		}
	}

	// 如果 Job 数量 <= 3，不需要清理
	if len(templateJobs) <= 3 {
		return nil
	}

	// 按创建时间排序（新的在前）
	// 使用冒泡排序，简单实用
	for i := 0; i < len(templateJobs)-1; i++ {
		for j := i + 1; j < len(templateJobs); j++ {
			if templateJobs[i].CreationTimestamp.Before(&templateJobs[j].CreationTimestamp) {
				templateJobs[i], templateJobs[j] = templateJobs[j], templateJobs[i]
			}
		}
	}

	// 保留前 3 个，删除其余的
	jobsToDelete := templateJobs[3:]
	for _, job := range jobsToDelete {
		logger.Info("Deleting old job", "job", job.Name, "created", job.CreationTimestamp)
		if err := r.Delete(ctx, &job, client.PropagationPolicy(metav1.DeletePropagationBackground)); err != nil {
			logger.Error(err, "Failed to delete old job", "job", job.Name)
			// 继续删除其他 Job，不返回错误
			continue
		}
	}

	if len(jobsToDelete) > 0 {
		logger.Info("Cleaned up old jobs", "count", len(jobsToDelete), "template", templatePrefix)
	}

	return nil
}

// SetupWithManager sets up the controller with the Manager.
func (r *WorkflowReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&workflowv1alpha1.Workflow{}).
		Owns(&batchv1.Job{}).
		Complete(r)
}
