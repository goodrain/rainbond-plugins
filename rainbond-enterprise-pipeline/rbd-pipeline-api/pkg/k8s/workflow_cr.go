package k8s

import (
	"context"
	"fmt"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// WorkflowSpec Workflow CR Spec 定义
type WorkflowSpec struct {
	Name        string                 `json:"name"`
	Description string                 `json:"description"`
	Cancelled   bool                   `json:"cancelled,omitempty"`
	Parameters  map[string]interface{} `json:"parameters,omitempty"`
	Stages      []Stage                `json:"stages"`
}

// Stage 阶段定义
type Stage struct {
	Name       string `json:"name"`
	TaskLayout string `json:"taskLayout"`
	Tasks      []Task `json:"tasks"`
}

// Task 任务定义
type Task struct {
	Type   string                 `json:"type"`
	Name   string                 `json:"name"`
	Config map[string]interface{} `json:"config"`
}

// WorkflowStatus Workflow CR Status 定义
type WorkflowStatus struct {
	Phase          string          `json:"phase"`
	CurrentStage   int             `json:"currentStage"`
	StartTime      *metav1.Time    `json:"startTime,omitempty"`
	CompletionTime *metav1.Time    `json:"completionTime,omitempty"`
	StageStatuses  []StageStatus   `json:"stageStatuses,omitempty"`
	ApprovalStatus *ApprovalStatus `json:"approvalStatus,omitempty"`
}

// StageStatus 阶段状态
type StageStatus struct {
	Name           string        `json:"name"`
	Index          int           `json:"index"`
	Phase          string        `json:"phase"`
	StartTime      *metav1.Time  `json:"startTime,omitempty"`
	CompletionTime *metav1.Time  `json:"completionTime,omitempty"`
	TaskStatuses   []TaskStatus  `json:"taskStatuses,omitempty"`
}

// TaskStatus 任务状态
type TaskStatus struct {
	Name           string       `json:"name"`
	Type           string       `json:"type"`
	Phase          string       `json:"phase"`
	StartTime      *metav1.Time `json:"startTime,omitempty"`
	CompletionTime *metav1.Time `json:"completionTime,omitempty"`
	Message        string       `json:"message,omitempty"`
	RetryCount     int          `json:"retryCount"`
}

// ApprovalStatus 审批状态
type ApprovalStatus struct {
	TaskIdentifier  string           `json:"taskIdentifier"`
	Status          string           `json:"status"`
	Approvers       []string         `json:"approvers"`
	ApprovalRecords []ApprovalRecord `json:"approvalRecords,omitempty"`
	Strategy        string           `json:"strategy"`
	TimeoutAt       *int64           `json:"timeoutAt,omitempty"`
	MessageId       string           `json:"messageId,omitempty"`
}

// ApprovalRecord 审批记录
type ApprovalRecord struct {
	Approver  string      `json:"approver"`
	Action    string      `json:"action"`
	Timestamp metav1.Time `json:"timestamp"`
	Comment   string      `json:"comment,omitempty"`
}

// CreateWorkflow 创建 Workflow CR
func (c *Client) CreateWorkflow(ctx context.Context, name string, spec WorkflowSpec) (*unstructured.Unstructured, error) {
	workflow := &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": "workflow.rainbond.io/v1alpha1",
			"kind":       "Workflow",
			"metadata": map[string]interface{}{
				"name":      name,
				"namespace": c.namespace,
				"labels": map[string]interface{}{
					"app": "rbd-pipeline",
				},
			},
			"spec": spec,
		},
	}

	gvr := GetWorkflowGVR()
	created, err := c.dynamicClient.Resource(gvr).Namespace(c.namespace).Create(ctx, workflow, metav1.CreateOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to create workflow CR: %w", err)
	}

	return created, nil
}

// GetWorkflow 获取 Workflow CR
func (c *Client) GetWorkflow(ctx context.Context, name string) (*unstructured.Unstructured, error) {
	gvr := GetWorkflowGVR()
	workflow, err := c.dynamicClient.Resource(gvr).Namespace(c.namespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get workflow CR: %w", err)
	}

	return workflow, nil
}

// DeleteWorkflow 删除 Workflow CR
func (c *Client) DeleteWorkflow(ctx context.Context, name string) error {
	gvr := GetWorkflowGVR()
	err := c.dynamicClient.Resource(gvr).Namespace(c.namespace).Delete(ctx, name, metav1.DeleteOptions{})
	if err != nil {
		return fmt.Errorf("failed to delete workflow CR: %w", err)
	}

	return nil
}

// UpdateWorkflowCancelled 更新 Workflow CR 的 cancelled 字段
func (c *Client) UpdateWorkflowCancelled(ctx context.Context, name string) error {
	gvr := GetWorkflowGVR()

	// 获取当前 CR
	workflow, err := c.GetWorkflow(ctx, name)
	if err != nil {
		return err
	}

	// 更新 cancelled 字段
	spec, found, err := unstructured.NestedMap(workflow.Object, "spec")
	if err != nil || !found {
		return fmt.Errorf("failed to get spec: %w", err)
	}

	spec["cancelled"] = true
	if err := unstructured.SetNestedMap(workflow.Object, spec, "spec"); err != nil {
		return fmt.Errorf("failed to set spec: %w", err)
	}

	// 更新 CR
	_, err = c.dynamicClient.Resource(gvr).Namespace(c.namespace).Update(ctx, workflow, metav1.UpdateOptions{})
	if err != nil {
		return fmt.Errorf("failed to update workflow CR: %w", err)
	}

	return nil
}

// GetWorkflowStatus 获取 Workflow CR Status
func (c *Client) GetWorkflowStatus(ctx context.Context, name string) (*WorkflowStatus, error) {
	workflow, err := c.GetWorkflow(ctx, name)
	if err != nil {
		return nil, err
	}

	// 解析 status 字段
	statusMap, found, err := unstructured.NestedMap(workflow.Object, "status")
	if err != nil {
		return nil, fmt.Errorf("failed to get status: %w", err)
	}
	if !found {
		// Status 还未初始化
		return &WorkflowStatus{
			Phase: "Pending",
		}, nil
	}

	// 手动解析 status（因为使用的是 unstructured）
	status := &WorkflowStatus{}

	if phase, ok := statusMap["phase"].(string); ok {
		status.Phase = phase
	}

	if currentStage, ok := statusMap["currentStage"].(int64); ok {
		status.CurrentStage = int(currentStage)
	}

	// 解析时间字段
	if startTime, ok := statusMap["startTime"].(string); ok {
		t, _ := time.Parse(time.RFC3339, startTime)
		status.StartTime = &metav1.Time{Time: t}
	}

	if completionTime, ok := statusMap["completionTime"].(string); ok {
		t, _ := time.Parse(time.RFC3339, completionTime)
		status.CompletionTime = &metav1.Time{Time: t}
	}

	// 解析 stageStatuses
	if stageStatuses, ok := statusMap["stageStatuses"].([]interface{}); ok {
		status.StageStatuses = make([]StageStatus, 0, len(stageStatuses))
		for _, stageInterface := range stageStatuses {
			stageMap, ok := stageInterface.(map[string]interface{})
			if !ok {
				continue
			}

			stage := StageStatus{}
			if name, ok := stageMap["name"].(string); ok {
				stage.Name = name
			}
			if index, ok := stageMap["index"].(int64); ok {
				stage.Index = int(index)
			}
			if phase, ok := stageMap["phase"].(string); ok {
				stage.Phase = phase
			}
			if startTime, ok := stageMap["startTime"].(string); ok {
				t, _ := time.Parse(time.RFC3339, startTime)
				stage.StartTime = &metav1.Time{Time: t}
			}
			if completionTime, ok := stageMap["completionTime"].(string); ok {
				t, _ := time.Parse(time.RFC3339, completionTime)
				stage.CompletionTime = &metav1.Time{Time: t}
			}

			// 解析 taskStatuses
			if taskStatuses, ok := stageMap["taskStatuses"].([]interface{}); ok {
				stage.TaskStatuses = make([]TaskStatus, 0, len(taskStatuses))
				for _, taskInterface := range taskStatuses {
					taskMap, ok := taskInterface.(map[string]interface{})
					if !ok {
						continue
					}

					task := TaskStatus{}
					if name, ok := taskMap["name"].(string); ok {
						task.Name = name
					}
					if taskType, ok := taskMap["type"].(string); ok {
						task.Type = taskType
					}
					if phase, ok := taskMap["phase"].(string); ok {
						task.Phase = phase
					}
					if message, ok := taskMap["message"].(string); ok {
						task.Message = message
					}
					if retryCount, ok := taskMap["retryCount"].(int64); ok {
						task.RetryCount = int(retryCount)
					}
					if startTime, ok := taskMap["startTime"].(string); ok {
						t, _ := time.Parse(time.RFC3339, startTime)
						task.StartTime = &metav1.Time{Time: t}
					}
					if completionTime, ok := taskMap["completionTime"].(string); ok {
						t, _ := time.Parse(time.RFC3339, completionTime)
						task.CompletionTime = &metav1.Time{Time: t}
					}

					stage.TaskStatuses = append(stage.TaskStatuses, task)
				}
			}

			status.StageStatuses = append(status.StageStatuses, stage)
		}
	}

	return status, nil
}

// GenerateWorkflowCRName 生成 Workflow CR 名称
// 格式：wf-{short-uuid}-{timestamp}
// 示例：wf-c94d5555-20260126-150405
// 长度：3 + 8 + 1 + 15 = 27 字符（远低于 K8s 名称和 label 的 63 字符限制）
func GenerateWorkflowCRName(templateUUID string) string {
	// 使用 UUID 的前 8 位作为短标识符
	shortUUID := templateUUID
	if len(templateUUID) > 8 {
		shortUUID = templateUUID[:8]
	}

	// 使用紧凑的时间戳格式
	timestamp := time.Now().Format("20060102-150405")

	return fmt.Sprintf("wf-%s-%s", shortUUID, timestamp)
}

// DeleteWorkflowsByPrefix 删除指定前缀的所有 Workflow CR
// 用于删除模板时清理所有关联的执行记录
// Workflow CR 通过 OwnerReference 级联删除关联的 Job
func (c *Client) DeleteWorkflowsByPrefix(ctx context.Context, prefix string) error {
	gvr := GetWorkflowGVR()

	// 列出所有 Workflow CR
	list, err := c.dynamicClient.Resource(gvr).Namespace(c.namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return fmt.Errorf("failed to list workflows: %w", err)
	}

	// 删除匹配前缀的 Workflow CR
	deletedCount := 0
	for _, item := range list.Items {
		name := item.GetName()
		if len(name) >= len(prefix) && name[:len(prefix)] == prefix {
			// 删除 Workflow CR（级联删除关联的 Job）
			err := c.dynamicClient.Resource(gvr).Namespace(c.namespace).Delete(ctx, name, metav1.DeleteOptions{
				PropagationPolicy: func() *metav1.DeletionPropagation {
					policy := metav1.DeletePropagationBackground
					return &policy
				}(),
			})
			if err != nil {
				// 记录错误但继续删除其他资源
				fmt.Printf("Warning: failed to delete workflow %s: %v\n", name, err)
				continue
			}
			deletedCount++
		}
	}

	if deletedCount > 0 {
		fmt.Printf("Deleted %d workflow(s) with prefix %s\n", deletedCount, prefix)
	}

	return nil
}

// UpdateWorkflowStatus 更新 Workflow CR Status
func (c *Client) UpdateWorkflowStatus(ctx context.Context, name string, status *WorkflowStatus) error {
	gvr := GetWorkflowGVR()

	// 获取当前 CR
	workflow, err := c.GetWorkflow(ctx, name)
	if err != nil {
		return err
	}

	// 将 status 转换为 map
	statusMap := make(map[string]interface{})
	statusMap["phase"] = status.Phase
	statusMap["currentStage"] = status.CurrentStage

	if status.StartTime != nil {
		statusMap["startTime"] = status.StartTime.Format(time.RFC3339)
	}
	if status.CompletionTime != nil {
		statusMap["completionTime"] = status.CompletionTime.Format(time.RFC3339)
	}

	// 转换 stageStatuses
	if len(status.StageStatuses) > 0 {
		stageStatusesArray := make([]interface{}, 0, len(status.StageStatuses))
		for _, stage := range status.StageStatuses {
			stageMap := map[string]interface{}{
				"name":  stage.Name,
				"index": stage.Index,
				"phase": stage.Phase,
			}
			if stage.StartTime != nil {
				stageMap["startTime"] = stage.StartTime.Format(time.RFC3339)
			}
			if stage.CompletionTime != nil {
				stageMap["completionTime"] = stage.CompletionTime.Format(time.RFC3339)
			}

			// 转换 taskStatuses
			if len(stage.TaskStatuses) > 0 {
				taskStatusesArray := make([]interface{}, 0, len(stage.TaskStatuses))
				for _, task := range stage.TaskStatuses {
					taskMap := map[string]interface{}{
						"name":       task.Name,
						"type":       task.Type,
						"phase":      task.Phase,
						"message":    task.Message,
						"retryCount": task.RetryCount,
					}
					if task.StartTime != nil {
						taskMap["startTime"] = task.StartTime.Format(time.RFC3339)
					}
					if task.CompletionTime != nil {
						taskMap["completionTime"] = task.CompletionTime.Format(time.RFC3339)
					}
					taskStatusesArray = append(taskStatusesArray, taskMap)
				}
				stageMap["taskStatuses"] = taskStatusesArray
			}

			stageStatusesArray = append(stageStatusesArray, stageMap)
		}
		statusMap["stageStatuses"] = stageStatusesArray
	}

	// 转换 approvalStatus
	if status.ApprovalStatus != nil {
		approvalMap := map[string]interface{}{
			"taskIdentifier": status.ApprovalStatus.TaskIdentifier,
			"status":         status.ApprovalStatus.Status,
			"approvers":      status.ApprovalStatus.Approvers,
			"strategy":       status.ApprovalStatus.Strategy,
		}
		if status.ApprovalStatus.TimeoutAt != nil {
			approvalMap["timeoutAt"] = *status.ApprovalStatus.TimeoutAt
		}
		if status.ApprovalStatus.MessageId != "" {
			approvalMap["messageId"] = status.ApprovalStatus.MessageId
		}

		// 转换 approvalRecords
		if len(status.ApprovalStatus.ApprovalRecords) > 0 {
			recordsArray := make([]interface{}, 0, len(status.ApprovalStatus.ApprovalRecords))
			for _, record := range status.ApprovalStatus.ApprovalRecords {
				recordMap := map[string]interface{}{
					"approver":  record.Approver,
					"action":    record.Action,
					"timestamp": record.Timestamp.Format(time.RFC3339),
				}
				if record.Comment != "" {
					recordMap["comment"] = record.Comment
				}
				recordsArray = append(recordsArray, recordMap)
			}
			approvalMap["approvalRecords"] = recordsArray
		}

		statusMap["approvalStatus"] = approvalMap
	}

	// 更新 status
	if err := unstructured.SetNestedMap(workflow.Object, statusMap, "status"); err != nil {
		return fmt.Errorf("failed to set status: %w", err)
	}

	// 更新 CR
	_, err = c.dynamicClient.Resource(gvr).Namespace(c.namespace).UpdateStatus(ctx, workflow, metav1.UpdateOptions{})
	if err != nil {
		return fmt.Errorf("failed to update workflow status: %w", err)
	}

	return nil
}
