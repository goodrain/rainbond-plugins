package tasks

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

// GrayRollbackExecutor 灰度回滚任务执行器
type GrayRollbackExecutor struct {
	config     TaskConfig
	httpClient *http.Client
}

// NewGrayRollbackExecutor 创建灰度回滚任务执行器
func NewGrayRollbackExecutor(config TaskConfig) *GrayRollbackExecutor {
	return &GrayRollbackExecutor{
		config: config,
		httpClient: &http.Client{
			Timeout: 300 * time.Second,
		},
	}
}

// GrayRollbackConfig 灰度回滚任务配置
type GrayRollbackConfig struct {
	// 路径参数
	TeamID     string `json:"team_id"`     // 团队 ID
	RegionName string `json:"region_name"` // 集群名称
	AppID      int    `json:"app_id"`      // 原应用 ID

	// 回滚参数
	TemplateID string `json:"template_id"` // 应用模板 ID (group_key)

	// 从环境变量读取
	rainbondAPIURL string // Rainbond API 地址
	rainbondToken  string // Rainbond API Token
}

// GrayRollbackRequest Rainbond 灰度回滚请求
type GrayRollbackRequest struct {
	TemplateID string `json:"template_id"`
}

// GrayRollbackResponse Rainbond 灰度回滚响应
type GrayRollbackResponse struct {
	Code    int    `json:"code"`
	Msg     string `json:"msg"`
	MsgShow string `json:"msg_show"`
	Bean    struct {
		AppID               int    `json:"app_id"`
		AppName             string `json:"app_name"`
		DomainName          string `json:"domain_name"`
		DeletedServiceCount int    `json:"deleted_service_count"`
	} `json:"bean"`
}

// Execute 执行灰度回滚任务
func (e *GrayRollbackExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
	// 解析配置
	rollbackConfig, err := e.parseConfig(config)
	if err != nil {
		return fmt.Errorf("failed to parse gray rollback config: %w", err)
	}

	// 验证配置
	if err := e.validateConfig(rollbackConfig); err != nil {
		return fmt.Errorf("invalid gray rollback config: %w", err)
	}

	return e.executeRollback(ctx, rollbackConfig)
}

// executeRollback 执行灰度回滚
func (e *GrayRollbackExecutor) executeRollback(ctx context.Context, config *GrayRollbackConfig) error {
	e.config.Logger.Infof("Executing gray rollback")
	e.config.Logger.Infof("  Team: %s, Region: %s", config.TeamID, config.RegionName)
	e.config.Logger.Infof("  App ID: %d", config.AppID)
	e.config.Logger.Infof("  Template ID: %s", config.TemplateID)

	// 构建 URL
	url := fmt.Sprintf("%s/openapi/v1/teams/%s/regions/%s/apps/%d/gray-rollback",
		config.rainbondAPIURL,
		config.TeamID,
		config.RegionName,
		config.AppID,
	)

	// 构建请求体
	reqBody := GrayRollbackRequest{
		TemplateID: config.TemplateID,
	}

	reqData, err := json.Marshal(reqBody)
	if err != nil {
		return fmt.Errorf("failed to marshal request: %w", err)
	}

	e.config.Logger.Debugf("API Request: POST %s", url)
	e.config.Logger.Debugf("Request Body: %s", string(reqData))

	// 创建 HTTP 请求
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewBuffer(reqData))
	if err != nil {
		return fmt.Errorf("failed to create request: %w", err)
	}

	// 设置请求头
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", config.rainbondToken)

	// 发送请求
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	// 读取响应
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("failed to read response: %w", err)
	}

	e.config.Logger.Debugf("API Response: Status=%d, Body=%s", resp.StatusCode, string(body))

	// 解析响应
	var response GrayRollbackResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return fmt.Errorf("failed to parse response: %w", err)
	}

	// 检查业务错误码
	if response.Code != 200 {
		return fmt.Errorf("API error: code=%d, msg=%s, msg_show=%s",
			response.Code, response.Msg, response.MsgShow)
	}

	// 输出成功信息
	e.config.Logger.Infof("Gray rollback completed successfully")
	e.config.Logger.Infof("  App ID: %d", response.Bean.AppID)
	e.config.Logger.Infof("  App Name: %s", response.Bean.AppName)
	e.config.Logger.Infof("  Domain Name: %s", response.Bean.DomainName)
	e.config.Logger.Infof("  Deleted Service Count: %d", response.Bean.DeletedServiceCount)
	e.config.Logger.Infof("Message: %s", response.MsgShow)

	return nil
}

// parseConfig 解析配置
func (e *GrayRollbackExecutor) parseConfig(config map[string]interface{}) (*GrayRollbackConfig, error) {
	configJSON, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}

	var rollbackConfig GrayRollbackConfig
	if err := json.Unmarshal(configJSON, &rollbackConfig); err != nil {
		return nil, err
	}

	// 从环境变量读取 API 配置
	rollbackConfig.rainbondAPIURL = os.Getenv("RAINBOND_API_URL")
	rollbackConfig.rainbondToken = os.Getenv("RAINBOND_API_TOKEN")

	return &rollbackConfig, nil
}

// validateConfig 验证配置
func (e *GrayRollbackExecutor) validateConfig(config *GrayRollbackConfig) error {
	// 验证环境变量
	if config.rainbondAPIURL == "" {
		return fmt.Errorf("RAINBOND_API_URL environment variable is required")
	}
	if config.rainbondToken == "" {
		return fmt.Errorf("RAINBOND_API_TOKEN environment variable is required")
	}

	// 验证必填参数
	if config.TeamID == "" {
		return fmt.Errorf("team_id is required")
	}
	if config.RegionName == "" {
		return fmt.Errorf("region_name is required")
	}
	if config.AppID == 0 {
		return fmt.Errorf("app_id is required")
	}
	if config.TemplateID == "" {
		return fmt.Errorf("template_id is required")
	}

	return nil
}
