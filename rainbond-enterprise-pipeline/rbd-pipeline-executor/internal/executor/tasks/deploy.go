package tasks

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// DeployExecutor 部署任务执行器
// 调用 Rainbond API 执行智能部署（自动判断安装或升级）
type DeployExecutor struct {
	config     TaskConfig
	httpClient *http.Client
}

// NewDeployExecutor 创建部署任务执行器
func NewDeployExecutor(config TaskConfig) *DeployExecutor {
	return &DeployExecutor{
		config: config,
		httpClient: &http.Client{
			Timeout: 300 * time.Second, // 部署可能需要较长时间
		},
	}
}

// DeployConfig 部署任务配置
// 注意：APIBaseURL 和 Token 从环境变量读取，不在配置中传递
type DeployConfig struct {
	// 路径参数
	TeamID     string `json:"team_id"`     // 团队 ID
	RegionName string `json:"region_name"` // 集群名称

	// 请求参数
	AppName          string `json:"app_name"`              // 应用 ID
	TemplateID       string `json:"template_id"`           // 模板 ID
	InstallFromCloud bool   `json:"install_from_cloud"`    // 是否从云端市场安装
	MarketName       string `json:"market_name,omitempty"` // 云端市场名称

	// 从环境变量读取（由 Operator 传递给 Job）
	apiBaseURL string // 内部使用，从 RAINBOND_API_URL 环境变量读取
	token      string // 内部使用，从 RAINBOND_API_TOKEN 环境变量读取
}

// SmartDeployRequest Rainbond 智能部署请求
type SmartDeployRequest struct {
	AppName          string `json:"app_name"`
	TemplateID       string `json:"template_id"`
	InstallFromCloud bool   `json:"install_from_cloud"`
	MarketName       string `json:"market_name,omitempty"`
}

// SmartDeployResponse Rainbond 智能部署响应
type SmartDeployResponse struct {
	Code    int    `json:"code"`
	Msg     string `json:"msg"`
	MsgShow string `json:"msg_show"`
	Bean    struct {
		Action          string `json:"action"`            // install, upgrade, skip
		TemplateID      string `json:"template_id"`       // 模板 ID
		TemplateVersion string `json:"template_version"`  // 模板版本
		CurrentVersion  string `json:"current_version"`   // 当前版本（skip 时）
		UpgradeRecordID int    `json:"upgrade_record_id"` // 升级记录 ID（upgrade 时）
	} `json:"bean"`
}

// Execute 执行部署任务
func (e *DeployExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
	// 解析配置
	deployConfig, err := e.parseConfig(config)
	if err != nil {
		return fmt.Errorf("failed to parse deploy config: %w", err)
	}

	// 验证必填参数
	if err := e.validateConfig(deployConfig); err != nil {
		return fmt.Errorf("invalid deploy config: %w", err)
	}

	e.config.Logger.Infof("Starting deployment to Rainbond")
	e.config.Logger.Infof("  Team: %s, Region: %s", deployConfig.TeamID, deployConfig.RegionName)
	e.config.Logger.Infof("  App Name: %s", deployConfig.AppName)
	e.config.Logger.Infof("  Template: %s", deployConfig.TemplateID)

	// 执行部署
	response, err := e.smartDeploy(ctx, deployConfig)
	if err != nil {
		return fmt.Errorf("deployment failed: %w", err)
	}

	// 处理响应
	return e.handleResponse(response)
}

// parseConfig 解析配置
func (e *DeployExecutor) parseConfig(config map[string]interface{}) (*DeployConfig, error) {
	// 将 map 转换为 JSON 再解析为结构体
	configJSON, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}

	var deployConfig DeployConfig
	if err := json.Unmarshal(configJSON, &deployConfig); err != nil {
		return nil, err
	}
	deployConfig.MarketName = strings.TrimSpace(deployConfig.MarketName)

	// 从环境变量读取 API 配置
	deployConfig.apiBaseURL = os.Getenv("RAINBOND_API_URL")
	deployConfig.token = os.Getenv("RAINBOND_API_TOKEN")

	return &deployConfig, nil
}

// validateConfig 验证配置
func (e *DeployExecutor) validateConfig(config *DeployConfig) error {
	// 验证环境变量配置
	if config.apiBaseURL == "" {
		return fmt.Errorf("RAINBOND_API_URL environment variable is required")
	}
	if config.token == "" {
		return fmt.Errorf("RAINBOND_API_TOKEN environment variable is required")
	}

	// 验证任务配置
	if config.TeamID == "" {
		return fmt.Errorf("team_id is required")
	}
	if config.RegionName == "" {
		return fmt.Errorf("region_name is required")
	}
	if config.AppName == "" {
		return fmt.Errorf("app_id is required")
	}
	if config.TemplateID == "" {
		return fmt.Errorf("template_id is required")
	}
	// Console chooses local/cloud templates by market_name. Never let an
	// incomplete cloud task fall back to a same-ID local template, or let a
	// stale market name turn an explicitly local task into a cloud request.
	if config.InstallFromCloud && config.MarketName == "" {
		return fmt.Errorf("market_name is required when install_from_cloud is true")
	}
	if !config.InstallFromCloud && config.MarketName != "" {
		return fmt.Errorf("market_name must be empty when install_from_cloud is false")
	}

	return nil
}

// smartDeploy 调用 Rainbond 智能部署 API
func (e *DeployExecutor) smartDeploy(ctx context.Context, config *DeployConfig) (*SmartDeployResponse, error) {
	// 构建 URL
	url := fmt.Sprintf("%s/openapi/v1/teams/%s/regions/%s/app-model/smart-deploy",
		config.apiBaseURL,
		config.TeamID,
		config.RegionName,
	)

	// 构建请求体
	reqBody := SmartDeployRequest{
		AppName:    config.AppName,
		TemplateID: config.TemplateID,

		InstallFromCloud: config.InstallFromCloud,
		MarketName:       config.MarketName,
	}

	reqData, err := json.Marshal(reqBody)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal request: %w", err)
	}

	e.config.Logger.Debugf("API Request: POST %s", url)
	e.config.Logger.Debugf("Request Body: %s", string(reqData))

	// 创建 HTTP 请求
	req, err := http.NewRequestWithContext(ctx, "POST", url, bytes.NewBuffer(reqData))
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	// 设置请求头
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", config.token)

	// 发送请求
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	// 读取响应
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	e.config.Logger.Debugf("API Response: Status=%d, Body=%s", resp.StatusCode, string(body))

	// 解析响应
	var response SmartDeployResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	return &response, nil
}

// handleResponse 处理 API 响应
func (e *DeployExecutor) handleResponse(response *SmartDeployResponse) error {
	// 检查业务错误码
	if response.Code != 200 {
		return fmt.Errorf("API error: code=%d, msg=%s, msg_show=%s",
			response.Code, response.Msg, response.MsgShow)
	}

	// 根据 action 输出不同的日志
	switch response.Bean.Action {
	case "install":
		e.config.Logger.Infof("✓ Template installed successfully")
		e.config.Logger.Infof("  Template: %s@%s",
			response.Bean.TemplateID,
			response.Bean.TemplateVersion)

	case "upgrade":
		e.config.Logger.Infof("✓ Template upgraded successfully")
		e.config.Logger.Infof("  Template: %s@%s",
			response.Bean.TemplateID,
			response.Bean.TemplateVersion)
		if response.Bean.UpgradeRecordID > 0 {
			e.config.Logger.Infof("  Upgrade Record ID: %d", response.Bean.UpgradeRecordID)
		}

	case "skip":
		e.config.Logger.Infof("✓ Template is already up-to-date, no upgrade needed")
		e.config.Logger.Infof("  Current Version: %s", response.Bean.CurrentVersion)
		e.config.Logger.Infof("  Template Version: %s", response.Bean.TemplateVersion)

	default:
		e.config.Logger.Warnf("Unknown action: %s", response.Bean.Action)
	}

	e.config.Logger.Infof("Message: %s", response.MsgShow)

	return nil
}
