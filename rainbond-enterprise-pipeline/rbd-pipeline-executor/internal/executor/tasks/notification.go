package tasks

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"

	lark "github.com/larksuite/oapi-sdk-go/v3"
	larkcore "github.com/larksuite/oapi-sdk-go/v3/core"
	larkim "github.com/larksuite/oapi-sdk-go/v3/service/im/v1"
)

// NotificationExecutor 通知任务执行器
// 支持多种通知渠道：飞书、钉钉、企业微信、Slack、邮件等
type NotificationExecutor struct {
	config TaskConfig
}

// NewNotificationExecutor 创建通知任务执行器
func NewNotificationExecutor(config TaskConfig) *NotificationExecutor {
	return &NotificationExecutor{
		config: config,
	}
}

// NotificationConfig 通知任务配置
type NotificationConfig struct {
	// 通知渠道：lark, dingtalk, wecom, slack, email
	Channel string `json:"channel"`

	// 飞书/Lark 配置
	Lark *LarkNotificationConfig `json:"lark,omitempty"`

	// 钉钉配置（待实现）
	DingTalk *DingTalkNotificationConfig `json:"dingtalk,omitempty"`

	// 企业微信配置（待实现）
	WeCom *WeComNotificationConfig `json:"wecom,omitempty"`

	// Slack 配置（待实现）
	Slack *SlackNotificationConfig `json:"slack,omitempty"`

	// 邮件配置（待实现）
	Email *EmailNotificationConfig `json:"email,omitempty"`
}

// LarkNotificationConfig 飞书通知配置
type LarkNotificationConfig struct {
	// 接收者 ID 类型：open_id, user_id, union_id, email, chat_id
	ReceiveIdType string `json:"receive_id_type"`

	// 接收者 ID（用户或群聊）- 单个接收者，兼容旧配置
	ReceiveId string `json:"receive_id,omitempty"`

	// 接收者 ID 列表 - 支持多个接收者，优先使用此字段
	ReceiveIds []string `json:"receive_ids,omitempty"`

	// 消息类型：text, post, image, interactive, share_chat, share_user
	MsgType string `json:"msg_type"`

	// 消息内容（JSON 字符串）
	Content string `json:"content"`

	// 消息 UUID（可选，用于防重）
	UUID string `json:"uuid,omitempty"`

	// 从环境变量读取（由 Operator 传递）
	appID     string
	appSecret string
}

// DingTalkNotificationConfig 钉钉通知配置（待实现）
type DingTalkNotificationConfig struct {
	WebhookURL string `json:"webhook_url"`
	Secret     string `json:"secret,omitempty"`
	MsgType    string `json:"msg_type"`
	Content    string `json:"content"`
}

// WeComNotificationConfig 企业微信通知配置（待实现）
type WeComNotificationConfig struct {
	WebhookURL string `json:"webhook_url"`
	MsgType    string `json:"msg_type"`
	Content    string `json:"content"`
}

// SlackNotificationConfig Slack 通知配置（待实现）
type SlackNotificationConfig struct {
	WebhookURL string `json:"webhook_url"`
	Channel    string `json:"channel"`
	Username   string `json:"username,omitempty"`
	IconEmoji  string `json:"icon_emoji,omitempty"`
	Text       string `json:"text"`
}

// EmailNotificationConfig 邮件通知配置（待实现）
type EmailNotificationConfig struct {
	SMTPHost string   `json:"smtp_host"`
	SMTPPort int      `json:"smtp_port"`
	From     string   `json:"from"`
	To       []string `json:"to"`
	Subject  string   `json:"subject"`
	Body     string   `json:"body"`
	BodyType string   `json:"body_type"` // text, html
}

// Execute 执行通知任务
func (e *NotificationExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
	// 解析配置
	notifConfig, err := e.parseConfig(config)
	if err != nil {
		return fmt.Errorf("failed to parse notification config: %w", err)
	}

	// 验证配置
	if err := e.validateConfig(notifConfig); err != nil {
		return fmt.Errorf("invalid notification config: %w", err)
	}

	e.config.Logger.Infof("Sending notification via %s", notifConfig.Channel)

	// 根据通知渠道执行
	switch notifConfig.Channel {
	case "lark", "feishu":
		return e.sendLarkNotification(ctx, notifConfig.Lark)
	case "dingtalk":
		return e.sendDingTalkNotification(ctx, notifConfig.DingTalk)
	case "wecom":
		return e.sendWeComNotification(ctx, notifConfig.WeCom)
	case "slack":
		return e.sendSlackNotification(ctx, notifConfig.Slack)
	case "email":
		return e.sendEmailNotification(ctx, notifConfig.Email)
	default:
		return fmt.Errorf("unsupported notification channel: %s", notifConfig.Channel)
	}
}

// parseConfig 解析配置
func (e *NotificationExecutor) parseConfig(config map[string]interface{}) (*NotificationConfig, error) {
	configJSON, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}

	var notifConfig NotificationConfig
	if err := json.Unmarshal(configJSON, &notifConfig); err != nil {
		return nil, err
	}

	// 兼容扁平结构：如果 lark 对象为空但 channel 是 lark，尝试从顶层读取
	if (notifConfig.Channel == "lark" || notifConfig.Channel == "feishu") && notifConfig.Lark == nil {
		// 尝试从顶层配置构建 lark 对象
		larkConfig := &LarkNotificationConfig{}

		// 读取可能的飞书字段
		if receiveIdType, ok := config["receive_id_type"].(string); ok {
			larkConfig.ReceiveIdType = receiveIdType
		}
		if receiveId, ok := config["receive_id"].(string); ok {
			larkConfig.ReceiveId = receiveId
		}
		// 支持 receive_id 数组（可能是 []interface{} 或 []string）
		if receiveIds, ok := config["receive_id"].([]interface{}); ok {
			strIds := make([]string, 0, len(receiveIds))
			for _, id := range receiveIds {
				if strId, ok := id.(string); ok {
					strIds = append(strIds, strId)
				}
			}
			if len(strIds) > 0 {
				// 如果是数组，使用 receive_ids
				larkConfig.ReceiveIds = strIds
				larkConfig.ReceiveId = "" // 清空单个接收者
			}
		}
		// 支持 receive_ids 数组
		if receiveIds, ok := config["receive_ids"].([]interface{}); ok {
			strIds := make([]string, 0, len(receiveIds))
			for _, id := range receiveIds {
				if strId, ok := id.(string); ok {
					strIds = append(strIds, strId)
				}
			}
			larkConfig.ReceiveIds = strIds
		}
		if msgType, ok := config["msg_type"].(string); ok {
			larkConfig.MsgType = msgType
		}
		if content, ok := config["content"].(string); ok {
			larkConfig.Content = content
		}
		if uuid, ok := config["uuid"].(string); ok {
			larkConfig.UUID = uuid
		}

		notifConfig.Lark = larkConfig
	}

	// 读取飞书环境变量（如果是飞书通知）
	if notifConfig.Channel == "lark" || notifConfig.Channel == "feishu" {
		if notifConfig.Lark != nil {
			// 优先使用环境变量中的飞书配置
			// 如果没有配置，也可以从任务配置中读取（用于兼容）
			notifConfig.Lark.appID = getEnvOrDefault("LARK_APP_ID", "")
			notifConfig.Lark.appSecret = getEnvOrDefault("LARK_APP_SECRET", "")
		}
	}

	return &notifConfig, nil
}

// validateConfig 验证配置
func (e *NotificationExecutor) validateConfig(config *NotificationConfig) error {
	if config.Channel == "" {
		return fmt.Errorf("channel is required")
	}

	switch config.Channel {
	case "lark", "feishu":
		if config.Lark == nil {
			return fmt.Errorf("lark config is required for lark/feishu channel")
		}
		return e.validateLarkConfig(config.Lark)
	case "dingtalk":
		if config.DingTalk == nil {
			return fmt.Errorf("dingtalk config is required for dingtalk channel")
		}
		return e.validateDingTalkConfig(config.DingTalk)
	case "wecom":
		if config.WeCom == nil {
			return fmt.Errorf("wecom config is required for wecom channel")
		}
		return e.validateWeComConfig(config.WeCom)
	case "slack":
		if config.Slack == nil {
			return fmt.Errorf("slack config is required for slack channel")
		}
		return e.validateSlackConfig(config.Slack)
	case "email":
		if config.Email == nil {
			return fmt.Errorf("email config is required for email channel")
		}
		return e.validateEmailConfig(config.Email)
	default:
		return fmt.Errorf("unsupported channel: %s", config.Channel)
	}
}

// validateLarkConfig 验证飞书配置
func (e *NotificationExecutor) validateLarkConfig(config *LarkNotificationConfig) error {
	if config.appID == "" {
		return fmt.Errorf("LARK_APP_ID environment variable is required")
	}
	if config.appSecret == "" {
		return fmt.Errorf("LARK_APP_SECRET environment variable is required")
	}
	if config.ReceiveIdType == "" {
		return fmt.Errorf("receive_id_type is required")
	}
	// 至少需要一个接收者（receive_id 或 receive_ids）
	if config.ReceiveId == "" && len(config.ReceiveIds) == 0 {
		return fmt.Errorf("receive_id or receive_ids is required")
	}
	if config.MsgType == "" {
		return fmt.Errorf("msg_type is required")
	}
	if config.Content == "" {
		return fmt.Errorf("content is required")
	}
	return nil
}

// validateDingTalkConfig 验证钉钉配置
func (e *NotificationExecutor) validateDingTalkConfig(config *DingTalkNotificationConfig) error {
	if config.WebhookURL == "" {
		return fmt.Errorf("webhook_url is required")
	}
	return nil
}

// validateWeComConfig 验证企业微信配置
func (e *NotificationExecutor) validateWeComConfig(config *WeComNotificationConfig) error {
	if config.WebhookURL == "" {
		return fmt.Errorf("webhook_url is required")
	}
	return nil
}

// validateSlackConfig 验证 Slack 配置
func (e *NotificationExecutor) validateSlackConfig(config *SlackNotificationConfig) error {
	if config.WebhookURL == "" {
		return fmt.Errorf("webhook_url is required")
	}
	return nil
}

// validateEmailConfig 验证邮件配置
func (e *NotificationExecutor) validateEmailConfig(config *EmailNotificationConfig) error {
	if config.SMTPHost == "" {
		return fmt.Errorf("smtp_host is required")
	}
	if len(config.To) == 0 {
		return fmt.Errorf("at least one recipient is required")
	}
	return nil
}

// sendLarkNotification 发送飞书通知
func (e *NotificationExecutor) sendLarkNotification(ctx context.Context, config *LarkNotificationConfig) error {
	// 获取接收者列表（自动去重）
	receiveIds := e.getLarkReceiveIds(config)

	// 统计原始数量（用于日志）
	originalCount := len(config.ReceiveIds)
	if originalCount == 0 && config.ReceiveId != "" {
		originalCount = 1
	}

	if originalCount > len(receiveIds) {
		e.config.Logger.Infof("Deduplicated recipients: %d -> %d unique recipient(s)", originalCount, len(receiveIds))
	}

	e.config.Logger.Infof("Sending Lark notification to %d recipient(s) (%s)", len(receiveIds), config.ReceiveIdType)
	e.config.Logger.Debugf("Message type: %s", config.MsgType)

	// 替换消息内容中的环境变量
	content := e.replaceVariables(config.Content)

	// 创建飞书 Client
	client := lark.NewClient(config.appID, config.appSecret)

	// 发送失败的接收者列表
	var failedReceivers []string
	var failureDetails []string

	// 循环发送给每个接收者
	for i, receiveId := range receiveIds {
		e.config.Logger.Infof("  [%d/%d] Sending to %s", i+1, len(receiveIds), receiveId)

		// 构建请求体
		bodyBuilder := larkim.NewCreateMessageReqBodyBuilder().
			ReceiveId(receiveId).
			MsgType(config.MsgType).
			Content(content) // 使用替换后的内容

		// 如果提供了 UUID，为每个接收者生成唯一的 UUID
		if config.UUID != "" {
			// 为每个接收者添加不同的后缀，避免防重冲突
			uniqueUUID := fmt.Sprintf("%s-%d", config.UUID, i)
			bodyBuilder.Uuid(uniqueUUID)
		}

		// 构建请求
		req := larkim.NewCreateMessageReqBuilder().
			ReceiveIdType(config.ReceiveIdType).
			Body(bodyBuilder.Build()).
			Build()

		// 发送请求
		resp, err := client.Im.V1.Message.Create(ctx, req)
		if err != nil {
			e.config.Logger.Errorf("  Failed to send to %s: %v", receiveId, err)
			failedReceivers = append(failedReceivers, receiveId)
			continue
		}

		// 检查响应
		if !resp.Success() {
			failureMessage := formatLarkSendFailure(resp.Code, resp.Msg, config.ReceiveIdType, receiveId)
			e.config.Logger.Errorf("  Lark API error for %s (RequestId: %s): %s",
				receiveId, resp.RequestId(), failureMessage)
			failedReceivers = append(failedReceivers, receiveId)
			failureDetails = append(failureDetails, failureMessage)
			continue
		}

		e.config.Logger.Infof("  Message sent to %s (MessageId: %s)", receiveId, *resp.Data.MessageId)
		e.config.Logger.Debugf("  Response: %s", larkcore.Prettify(resp))
	}

	// 检查是否有发送失败的
	if len(failedReceivers) > 0 {
		if len(failureDetails) > 0 {
			return fmt.Errorf("failed to send message to %d receiver(s): %s", len(failedReceivers), strings.Join(failureDetails, "; "))
		}
		return fmt.Errorf("failed to send message to %d receiver(s): %v", len(failedReceivers), failedReceivers)
	}

	e.config.Logger.Infof("Lark notification sent successfully to all %d recipient(s)", len(receiveIds))
	return nil
}

// getLarkReceiveIds 获取飞书接收者 ID 列表（自动去重）
func (e *NotificationExecutor) getLarkReceiveIds(config *LarkNotificationConfig) []string {
	var ids []string

	// 优先使用 receive_ids（多个接收者）
	if len(config.ReceiveIds) > 0 {
		ids = config.ReceiveIds
	} else if config.ReceiveId != "" {
		// 兼容单个接收者的配置
		ids = []string{config.ReceiveId}
	} else {
		return []string{}
	}

	// 去重：使用 map 记录已出现的 ID
	seen := make(map[string]bool)
	uniqueIds := make([]string, 0, len(ids))

	for _, id := range ids {
		if id == "" {
			continue // 跳过空字符串
		}
		if !seen[id] {
			seen[id] = true
			uniqueIds = append(uniqueIds, id)
		}
	}

	return uniqueIds
}

func formatLarkSendFailure(code int, msg, receiveIdType, receiveId string) string {
	base := fmt.Sprintf(
		"code=%s, msg=%s, receive_id_type=%s, receive_id=%s",
		strconv.Itoa(code),
		msg,
		receiveIdType,
		receiveId,
	)

	if code == 230013 {
		return base + ", hint=机器人对该用户没有可用性，请检查飞书开放平台中是否已开启机器人能力、应用可用范围是否包含该用户、应用是否已在当前租户安装/发布；如果目标其实是群聊，请改用 chat_id 并确认机器人已在群内"
	}

	return base
}

// sendDingTalkNotification 发送钉钉通知（待实现）
func (e *NotificationExecutor) sendDingTalkNotification(ctx context.Context, config *DingTalkNotificationConfig) error {
	e.config.Logger.Warnf("DingTalk notification is not implemented yet")
	return fmt.Errorf("dingtalk notification not implemented")
}

// sendWeComNotification 发送企业微信通知（待实现）
func (e *NotificationExecutor) sendWeComNotification(ctx context.Context, config *WeComNotificationConfig) error {
	e.config.Logger.Warnf("WeCom notification is not implemented yet")
	return fmt.Errorf("wecom notification not implemented")
}

// sendSlackNotification 发送 Slack 通知（待实现）
func (e *NotificationExecutor) sendSlackNotification(ctx context.Context, config *SlackNotificationConfig) error {
	e.config.Logger.Warnf("Slack notification is not implemented yet")
	return fmt.Errorf("slack notification not implemented")
}

// sendEmailNotification 发送邮件通知（待实现）
func (e *NotificationExecutor) sendEmailNotification(ctx context.Context, config *EmailNotificationConfig) error {
	e.config.Logger.Warnf("Email notification is not implemented yet")
	return fmt.Errorf("email notification not implemented")
}

// getEnvOrDefault 获取环境变量或返回默认值
func getEnvOrDefault(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

// replaceVariables 替换消息内容中的环境变量
// 支持的变量：
// - ${WORKFLOW_NAME} : 流水线名称
// - ${STAGE_NAME}    : 阶段名称
// - ${TASK_NAME}     : 任务名称
func (e *NotificationExecutor) replaceVariables(content string) string {
	replacer := strings.NewReplacer(
		"${WORKFLOW_NAME}", e.config.WorkflowName,
		"${STAGE_NAME}", e.config.StageName,
		"${TASK_NAME}", e.config.TaskName,
	)

	return replacer.Replace(content)
}
