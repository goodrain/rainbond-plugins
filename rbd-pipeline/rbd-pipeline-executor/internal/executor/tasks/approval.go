package tasks

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"time"

	lark "github.com/larksuite/oapi-sdk-go/v3"
	larkapproval "github.com/larksuite/oapi-sdk-go/v3/service/approval/v4"
)

// ApprovalExecutor 审批任务执行器
// 使用飞书原生审批功能，通过轮询方式查询审批状态
type ApprovalExecutor struct {
	config TaskConfig
}

// NewApprovalExecutor 创建审批任务执行器
func NewApprovalExecutor(config TaskConfig) *ApprovalExecutor {
	return &ApprovalExecutor{
		config: config,
	}
}

// ApprovalConfig 审批任务配置
type ApprovalConfig struct {
	// 用户配置（从任务 config 解析）
	ApprovalTitle       string   `json:"approval_title"`       // 审批标题
	ApprovalDescription string   `json:"approval_description"` // 审批说明
	Approvers           []string `json:"approvers"`            // 审批人 user_id 列表
	Timeout             int      `json:"timeout"`              // 超时时间（秒），默认 3600

	// 从环境变量读取
	approvalCode string // LARK_APPROVAL_CODE
	userID       string // LARK_USER_ID - 审批发起人
	appID        string // LARK_APP_ID
	appSecret    string // LARK_APP_SECRET
}

// Execute 执行审批任务
func (e *ApprovalExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
	fmt.Println("[Approval] Starting approval task")

	// 1. 解析配置
	approvalConfig, err := e.parseConfig(config)
	if err != nil {
		return fmt.Errorf("failed to parse config: %w", err)
	}

	fmt.Printf("[Approval] Title: %s, Approvers: %d, Timeout: %ds\n",
		approvalConfig.ApprovalTitle, len(approvalConfig.Approvers), approvalConfig.Timeout)

	// 2. 验证配置
	if err := e.validateConfig(approvalConfig); err != nil {
		return fmt.Errorf("invalid config: %w", err)
	}

	// 3. 创建飞书客户端
	client := lark.NewClient(approvalConfig.appID, approvalConfig.appSecret)

	// 4. 获取审批定义
	definition, err := e.getApprovalDefinition(ctx, client, approvalConfig.approvalCode)
	if err != nil {
		return fmt.Errorf("failed to get approval definition: %w", err)
	}

	// 5. 构建表单数据
	formData, err := e.buildFormData(approvalConfig, definition)
	if err != nil {
		return fmt.Errorf("failed to build form data: %w", err)
	}

	// 6. 创建审批实例
	instanceCode, err := e.createApprovalInstance(ctx, client, approvalConfig, formData, definition)
	if err != nil {
		return fmt.Errorf("failed to create approval instance: %w", err)
	}

	fmt.Printf("[Approval] Instance created: %s\n", instanceCode)

	// 7. 轮询审批状态
	if err := e.pollApprovalStatus(ctx, client, instanceCode, approvalConfig.Timeout, approvalConfig); err != nil {
		return fmt.Errorf("approval failed: %w", err)
	}

	fmt.Println("[Approval] Approval completed successfully")
	return nil
}

// parseConfig 解析配置
func (e *ApprovalExecutor) parseConfig(config map[string]interface{}) (*ApprovalConfig, error) {
	// 将 map 转换为 JSON 再解析为结构体
	configJSON, err := json.Marshal(config)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal config: %w", err)
	}

	var approvalConfig ApprovalConfig
	if err := json.Unmarshal(configJSON, &approvalConfig); err != nil {
		return nil, fmt.Errorf("failed to unmarshal config: %w", err)
	}

	// 设置默认超时时间
	if approvalConfig.Timeout == 0 {
		approvalConfig.Timeout = 3600 // 默认 1 小时
	}

	// 从环境变量读取
	approvalConfig.approvalCode = os.Getenv("LARK_APPROVAL_CODE")
	approvalConfig.userID = os.Getenv("LARK_USER_ID")
	approvalConfig.appID = os.Getenv("LARK_APP_ID")
	approvalConfig.appSecret = os.Getenv("LARK_APP_SECRET")

	return &approvalConfig, nil
}

// validateConfig 验证配置
func (e *ApprovalExecutor) validateConfig(config *ApprovalConfig) error {
	// 验证环境变量
	if config.approvalCode == "" {
		return fmt.Errorf("LARK_APPROVAL_CODE environment variable is required")
	}
	if config.userID == "" {
		return fmt.Errorf("LARK_USER_ID environment variable is required")
	}
	if config.appID == "" {
		return fmt.Errorf("LARK_APP_ID environment variable is required")
	}
	if config.appSecret == "" {
		return fmt.Errorf("LARK_APP_SECRET environment variable is required")
	}

	// 验证用户配置
	if config.ApprovalTitle == "" {
		return fmt.Errorf("approval_title is required")
	}
	if config.ApprovalDescription == "" {
		return fmt.Errorf("approval_description is required")
	}
	if len(config.Approvers) == 0 {
		return fmt.Errorf("at least one approver is required")
	}
	if config.Timeout < 60 || config.Timeout > 86400 {
		return fmt.Errorf("timeout must be between 60 and 86400 seconds")
	}

	return nil
}

// ApprovalDefinition 审批定义
type ApprovalDefinition struct {
	ApprovalName string                   `json:"approval_name"`
	Form         string                   `json:"form"`
	NodeList     []ApprovalDefinitionNode `json:"node_list"`
}

// ApprovalDefinitionNode 审批节点定义
type ApprovalDefinitionNode struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
}

// FormWidget 表单控件定义
type FormWidget struct {
	ID       string `json:"id"`
	CustomID string `json:"custom_id"`
	Name     string `json:"name"`
	Type     string `json:"type"`
}

// getApprovalDefinition 获取审批定义
func (e *ApprovalExecutor) getApprovalDefinition(ctx context.Context, client *lark.Client, approvalCode string) (*ApprovalDefinition, error) {
	// 创建请求
	req := larkapproval.NewGetApprovalReqBuilder().
		ApprovalCode(approvalCode).
		Build()

	// 发送请求
	resp, err := client.Approval.Approval.Get(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("failed to get approval definition: %w", err)
	}

	// 检查响应
	if !resp.Success() {
		return nil, fmt.Errorf("failed to get approval definition: code=%d, msg=%s", resp.Code, resp.Msg)
	}

	// 解析审批定义
	var definition ApprovalDefinition
	definition.ApprovalName = *resp.Data.ApprovalName

	// Form 是 JSON 字符串
	if resp.Data.Form != nil {
		definition.Form = *resp.Data.Form
	}

	// 解析节点列表
	for _, node := range resp.Data.NodeList {
		definition.NodeList = append(definition.NodeList, ApprovalDefinitionNode{
			ID:   *node.NodeId,
			Name: *node.Name,
			Type: *node.NodeType,
		})
	}

	fmt.Printf("[Approval] Got definition: %s (%d nodes)\n", definition.ApprovalName, len(definition.NodeList))
	return &definition, nil
}

// buildFormData 构建表单数据
func (e *ApprovalExecutor) buildFormData(config *ApprovalConfig, definition *ApprovalDefinition) (string, error) {
	// 解析审批定义的 form 字段（JSON 字符串）
	var widgets []FormWidget
	if err := json.Unmarshal([]byte(definition.Form), &widgets); err != nil {
		return "", fmt.Errorf("failed to parse form definition: %w", err)
	}

	// 建立 custom_id 到 widget 的映射
	customIDToWidget := make(map[string]FormWidget)
	for _, widget := range widgets {
		if widget.CustomID != "" {
			customIDToWidget[widget.CustomID] = widget
		}
	}

	// 构建表单数据数组
	formDataArray := []map[string]interface{}{}

	// 审批标题
	if widget, ok := customIDToWidget["approval_title"]; ok {
		formDataArray = append(formDataArray, map[string]interface{}{
			"id":    widget.ID,
			"type":  widget.Type,
			"value": config.ApprovalTitle,
		})
	} else {
		return "", fmt.Errorf("approval_title widget not found in form definition")
	}

	// 审批说明
	if widget, ok := customIDToWidget["approval_description"]; ok {
		formDataArray = append(formDataArray, map[string]interface{}{
			"id":    widget.ID,
			"type":  widget.Type,
			"value": config.ApprovalDescription,
		})
	} else {
		return "", fmt.Errorf("approval_description widget not found in form definition")
	}

	// 转换为 JSON 字符串
	formDataJSON, err := json.Marshal(formDataArray)
	if err != nil {
		return "", fmt.Errorf("failed to marshal form data: %w", err)
	}

	return string(formDataJSON), nil
}

// createApprovalInstance 创建审批实例
func (e *ApprovalExecutor) createApprovalInstance(ctx context.Context, client *lark.Client, config *ApprovalConfig, formData string, definition *ApprovalDefinition) (string, error) {
	// 查找第一个审批节点
	var approverNodeID string
	for _, node := range definition.NodeList {
		if node.Type == "AND" || node.Type == "OR" {
			approverNodeID = node.ID
			break
		}
	}

	if approverNodeID == "" {
		return "", fmt.Errorf("no approver node found in approval definition")
	}

	// 构建审批人节点
	nodeApprovers := []*larkapproval.NodeApprover{
		{
			Key:   &approverNodeID,
			Value: config.Approvers,
		},
	}

	// 构建实例创建请求
	instanceCreate := &larkapproval.InstanceCreate{
		ApprovalCode:           &config.approvalCode,
		UserId:                 &config.userID,
		Form:                   &formData,
		NodeApproverOpenIdList: nodeApprovers,
	}

	// 创建请求
	req := larkapproval.NewCreateInstanceReqBuilder().
		InstanceCreate(instanceCreate).
		Build()

	// 发送请求
	resp, err := client.Approval.Instance.Create(ctx, req)
	if err != nil {
		return "", fmt.Errorf("failed to create approval instance: %w", err)
	}

	// 检查响应
	if !resp.Success() {
		return "", fmt.Errorf("failed to create approval instance: code=%d, msg=%s", resp.Code, resp.Msg)
	}

	// 返回实例 ID
	return *resp.Data.InstanceCode, nil
}

// ApprovalInstance 审批实例
type ApprovalInstance struct {
	Status string `json:"status"` // PENDING, APPROVED, REJECTED, CANCELED, DELETED
}

// getApprovalInstance 获取审批实例
func (e *ApprovalExecutor) getApprovalInstance(ctx context.Context, client *lark.Client, instanceCode string) (*ApprovalInstance, error) {
	// 创建请求
	req := larkapproval.NewGetInstanceReqBuilder().
		InstanceId(instanceCode).
		Build()

	// 发送请求
	resp, err := client.Approval.Instance.Get(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("failed to get approval instance: %w", err)
	}

	// 检查响应
	if !resp.Success() {
		return nil, fmt.Errorf("failed to get approval instance: code=%d, msg=%s", resp.Code, resp.Msg)
	}

	// 解析实例状态
	var instance ApprovalInstance
	instance.Status = *resp.Data.Status

	return &instance, nil
}

// cancelApprovalInstance 撤回审批实例
func (e *ApprovalExecutor) cancelApprovalInstance(ctx context.Context, client *lark.Client, approvalCode, instanceCode, userID string) error {
	// 构建撤回请求
	req := larkapproval.NewCancelInstanceReqBuilder().
		UserIdType("user_id").
		InstanceCancel(&larkapproval.InstanceCancel{
			ApprovalCode: &approvalCode,
			InstanceCode: &instanceCode,
			UserId:       &userID,
		}).
		Build()

	// 发送请求
	resp, err := client.Approval.Instance.Cancel(ctx, req)
	if err != nil {
		return fmt.Errorf("failed to cancel approval instance: %w", err)
	}

	// 检查响应
	if !resp.Success() {
		return fmt.Errorf("failed to cancel approval instance: code=%d, msg=%s", resp.Code, resp.Msg)
	}

	fmt.Println("[Approval] Instance cancelled successfully")
	return nil
}

// pollApprovalStatus 轮询审批状态
func (e *ApprovalExecutor) pollApprovalStatus(ctx context.Context, client *lark.Client, instanceCode string, timeout int, config *ApprovalConfig) error {
	fmt.Printf("[Approval] Polling status (timeout: %ds, interval: 5s)\n", timeout)

	// 计算超时时间
	deadline := time.Now().Add(time.Duration(timeout) * time.Second)

	// 轮询间隔
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()

	pollCount := 0

	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("context canceled: %w", ctx.Err())
		case <-ticker.C:
			pollCount++

			// 检查是否超时
			if time.Now().After(deadline) {
				fmt.Printf("[Approval] Timeout after %d seconds, cancelling instance\n", timeout)
				if err := e.cancelApprovalInstance(ctx, client, config.approvalCode, instanceCode, config.userID); err != nil {
					fmt.Printf("[Approval] Warning: failed to cancel instance: %v\n", err)
				}
				return fmt.Errorf("approval timeout after %d seconds", timeout)
			}

			// 获取审批实例
			instance, err := e.getApprovalInstance(ctx, client, instanceCode)
			if err != nil {
				return fmt.Errorf("failed to get approval instance: %w", err)
			}

			// 检查审批状态
			switch instance.Status {
			case "APPROVED":
				fmt.Println("[Approval] Approved")
				return nil
			case "REJECTED":
				fmt.Println("[Approval] Rejected")
				return fmt.Errorf("approval rejected")
			case "CANCELED":
				fmt.Println("[Approval] Canceled")
				return fmt.Errorf("approval canceled")
			case "DELETED":
				fmt.Println("[Approval] Deleted")
				return fmt.Errorf("approval deleted")
			case "PENDING":
				// 继续轮询
				if pollCount%6 == 0 { // 每30秒打印一次
					fmt.Printf("[Approval] Still pending (poll #%d)\n", pollCount)
				}
				continue
			default:
				return fmt.Errorf("unknown approval status: %s", instance.Status)
			}
		}
	}
}
