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

// GrayscaleExecutor 灰度发布任务执行器
// 统一处理首次灰度和后续灰度，通过 config.taskType 区分
type GrayscaleExecutor struct {
	config     TaskConfig
	httpClient *http.Client
}

// NewGrayscaleExecutor 创建灰度发布任务执行器
func NewGrayscaleExecutor(config TaskConfig) *GrayscaleExecutor {
	return &GrayscaleExecutor{
		config: config,
		httpClient: &http.Client{
			Timeout: 300 * time.Second,
		},
	}
}

// GrayscaleConfig 灰���发布任务配置
type GrayscaleConfig struct {
	// 任务类型：first（首次灰度）或 subsequent（后续灰度）
	TaskType string `json:"taskType"`

	// 路径参数
	TeamID     string `json:"team_id"`     // 团队 ID
	RegionName string `json:"region_name"` // 集群名称
	AppID      int    `json:"app_id"`      // 原应用 ID

	// 首次灰度参数
	TemplateID       string `json:"template_id,omitempty"`        // 应用模板 ID（首次灰度必填）
	MarketName       string `json:"market_name,omitempty"`        // 市场名称（从云端安装时必填）
	InstallFromCloud bool   `json:"install_from_cloud,omitempty"` // 是否从云端市场安装

	// 通用参数
	DomainName string `json:"domain_name"` // 域名
	GrayRatio  int    `json:"gray_ratio"`  // 灰度比例（0-100）

	// 从环境变量读取
	rainbondAPIURL string // Rainbond API 地址
	rainbondToken  string // Rainbond API Token
}

// GrayReleaseRequest Rainbon首次灰度发布请求
type GrayReleaseRequest struct {
	TemplateID       string `json:"template_id"`
	DomainName       string `json:"domain_name"`
	GrayRatio        int    `json:"gray_ratio"`
	MarketName       string `json:"market_name,omitempty"`
	InstallFromCloud bool   `json:"install_from_cloud"`
}

// UpdateGrayRatioRequest Rainbond 调整灰度比例请求
type UpdateGrayRatioRequest struct {
	TemplateID string `json:"template_id"`
	DomainName string `json:"domain_name"`
	GrayRatio  int    `json:"gray_ratio"`
}

// RainbondResponse Rainbond API 通用响应
type RainbondResponse struct {
	Code    int    `json:"code"`
	Msg     string `json:"msg"`
	MsgShow string `json:"msg_show"`
	Bean    struct {
		GrayAppID         int    `json:"gray_app_id"`
		GrayAppName       string `json:"gray_app_name"`
		OriginalAppWeight int    `json:"original_app_weight"`
		GrayAppWeight     int    `json:"gray_app_weight"`
	} `json:"bean"`
}

// GrayReleaseItem 灰度发布记录项
type GrayReleaseItem struct {
	ID         int    `json:"id"`
	AppID      int    `json:"app_id"`
	TemplateID string `json:"template_id"`
	Status     string `json:"status"`
}

// GrayReleaseListResponse 灰度发布列表响应
type GrayReleaseListResponse struct {
	Code    int    `json:"code"`
	Msg     string `json:"msg"`
	MsgShow string `json:"msg_show"`
	Data    struct {
		List []GrayReleaseItem `json:"list"`
	} `json:"data"`
}

// Execute 执行灰度发布任务
func (e *GrayscaleExecutor) Execute(ctx context.Context, config map[string]interface{}) error {
	// 解析配置
	grayConfig, err := e.parseConfig(config)
	if err != nil {
		return fmt.Errorf("failed to parse grayscale config: %w", err)
	}

	// 验证配置
	if err := e.validateConfig(grayConfig); err != nil {
		return fmt.Errorf("invalid grayscale config: %w", err)
	}

	// 根据 taskType 执行不同的逻辑
	switch grayConfig.TaskType {
	case "first":
		return e.executeFirstGrayRelease(ctx, grayConfig)
	case "subsequent":
		return e.executeSubsequentGrayRelease(ctx, grayConfig)
	default:
		return fmt.Errorf("invalid taskType: %s, must be 'first' or 'subsequent'", grayConfig.TaskType)
	}
}

// executeFirstGrayRelease 执行首次灰度发布
func (e *GrayscaleExecutor) executeFirstGrayRelease(ctx context.Context, config *GrayscaleConfig) error {
	e.config.Logger.Infof("Executing first gray release")
	e.config.Logger.Infof("  Team: %s, Region: %s", config.TeamID, config.RegionName)
	e.config.Logger.Infof("  App ID: %d", config.AppID)
	e.config.Logger.Infof("  Template: %s", config.TemplateID)
	e.config.Logger.Infof("  Domain: %s, Gray Ratio: %d%%", config.DomainName, config.GrayRatio)

	// 检查是否已存在活跃的灰度发布
	e.config.Logger.Infof("Checking for existing gray releases...")
	exists, err := e.checkExistingGrayRelease(ctx, config)
	if err != nil {
		e.config.Logger.Warnf("Failed to check existing gray releases: %v (continuing anyway)", err)
	} else if exists {
		return fmt.Errorf("gray release already exists for app %d with template %s, only one gray release is allowed per app and template", config.AppID, config.TemplateID)
	}
	e.config.Logger.Infof("No existing gray release found, proceeding...")

	// 构建 URL
	url := fmt.Sprintf("%s/openapi/v1/teams/%s/regions/%s/apps/%d/gray-release",
		config.rainbondAPIURL,
		config.TeamID,
		config.RegionName,
		config.AppID,
	)

	// 构建请求体
	reqBody := GrayReleaseRequest{
		TemplateID:       config.TemplateID,
		DomainName:       config.DomainName,
		GrayRatio:        config.GrayRatio,
		MarketName:       config.MarketName,
		InstallFromCloud: config.InstallFromCloud,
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
	var response RainbondResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return fmt.Errorf("failed to parse response: %w", err)
	}

	// 检查业务错误码
	if response.Code != 200 {
		return fmt.Errorf("API error: code=%d, msg=%s, msg_show=%s",
			response.Code, response.Msg, response.MsgShow)
	}

	// 输出成功信息
	e.config.Logger.Infof("First gray release created successfully")
	e.config.Logger.Infof("  Gray App ID: %d", response.Bean.GrayAppID)
	e.config.Logger.Infof("  Gray App Name: %s", response.Bean.GrayAppName)
	e.config.Logger.Infof("  Original App Weight: %d%%", response.Bean.OriginalAppWeight)
	e.config.Logger.Infof("  Gray App Weight: %d%%", response.Bean.GrayAppWeight)
	e.config.Logger.Infof("Message: %s", response.MsgShow)

	return nil
}

// executeSubsequentGrayRelease 执行后续灰度（调整比例）
func (e *GrayscaleExecutor) executeSubsequentGrayRelease(ctx context.Context, config *GrayscaleConfig) error {
	e.config.Logger.Infof("Executing subsequent gray release (update ratio)")
	e.config.Logger.Infof("  Team: %s, Region: %s", config.TeamID, config.RegionName)
	e.config.Logger.Infof("  App ID: %d", config.AppID)
	e.config.Logger.Infof("  Domain: %s, New Gray Ratio: %d%%", config.DomainName, config.GrayRatio)

	// 构建 URL
	url := fmt.Sprintf("%s/openapi/v1/teams/%s/regions/%s/apps/%d/gray-ratio",
		config.rainbondAPIURL,
		config.TeamID,
		config.RegionName,
		config.AppID,
	)

	// 构建请求体
	reqBody := UpdateGrayRatioRequest{
		TemplateID: config.TemplateID,
		DomainName: config.DomainName,
		GrayRatio:  config.GrayRatio,
	}

	reqData, err := json.Marshal(reqBody)
	if err != nil {
		return fmt.Errorf("failed to marshal request: %w", err)
	}

	e.config.Logger.Debugf("API Request: PUT %s", url)
	e.config.Logger.Debugf("Request Body: %s", string(reqData))

	// 创建 HTTP 请求
	req, err := http.NewRequestWithContext(ctx, "PUT", url, bytes.NewBuffer(reqData))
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
	var response RainbondResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return fmt.Errorf("failed to parse response: %w", err)
	}

	// 检查业务错误码
	if response.Code != 200 {
		return fmt.Errorf("API error: code=%d, msg=%s, msg_show=%s",
			response.Code, response.Msg, response.MsgShow)
	}

	// 输出成功信息
	e.config.Logger.Infof("Gray ratio updated successfully")
	e.config.Logger.Infof("  Original App Weight: %d%%", response.Bean.OriginalAppWeight)
	e.config.Logger.Infof("  Gray App Weight: %d%%", response.Bean.GrayAppWeight)
	e.config.Logger.Infof("Message: %s", response.MsgShow)

	return nil
}

// checkExistingGrayRelease 检查是否已存在活跃的灰度发布
func (e *GrayscaleExecutor) checkExistingGrayRelease(ctx context.Context, config *GrayscaleConfig) (bool, error) {
	// 构建查询 URL，只查询活跃状态的灰度发布
	url := fmt.Sprintf("%s/openapi/v1/gray-releases?status=active",
		config.rainbondAPIURL,
	)

	// 创建 HTTP 请求
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return false, fmt.Errorf("failed to create request: %w", err)
	}

	// 设置请求头
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", config.rainbondToken)

	// 发送请求
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return false, fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	// 读取响应
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return false, fmt.Errorf("failed to read response: %w", err)
	}

	e.config.Logger.Debugf("Gray releases query response: %s", string(body))

	// 解析响应
	var response GrayReleaseListResponse
	if err := json.Unmarshal(body, &response); err != nil {
		return false, fmt.Errorf("failed to parse response: %w", err)
	}

	// 检查业务错误码
	if response.Code != 200 {
		return false, fmt.Errorf("API error: code=%d, msg=%s, msg_show=%s",
			response.Code, response.Msg, response.MsgShow)
	}

	// 检查是否存在匹配的灰度发布
	for _, item := range response.Data.List {
		if item.AppID == config.AppID && item.TemplateID == config.TemplateID && item.Status == "active" {
			e.config.Logger.Infof("Found existing active gray release: ID=%d, AppID=%d, TemplateID=%s",
				item.ID, item.AppID, item.TemplateID)
			return true, nil
		}
	}

	return false, nil
}

// parseConfig 解析配置
func (e *GrayscaleExecutor) parseConfig(config map[string]interface{}) (*GrayscaleConfig, error) {
	configJSON, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}

	var grayConfig GrayscaleConfig
	if err := json.Unmarshal(configJSON, &grayConfig); err != nil {
		return nil, err
	}

	// 从环境变量读取 API 配置
	grayConfig.rainbondAPIURL = os.Getenv("RAINBOND_API_URL")
	grayConfig.rainbondToken = os.Getenv("RAINBOND_API_TOKEN")

	return &grayConfig, nil
}

// validateConfig 验证配置
func (e *GrayscaleExecutor) validateConfig(config *GrayscaleConfig) error {
	// 验证环境变量
	if config.rainbondAPIURL == "" {
		return fmt.Errorf("RAINBOND_API_URL environment variable is required")
	}
	if config.rainbondToken == "" {
		return fmt.Errorf("RAINBOND_API_TOKEN environment variable is required")
	}

	// 验证任务类型
	if config.TaskType != "first" && config.TaskType != "subsequent" {
		return fmt.Errorf("taskType must be 'first' or 'subsequent', got: %s", config.TaskType)
	}

	// 验证通用参数
	if config.TeamID == "" {
		return fmt.Errorf("team_id is required")
	}
	if config.RegionName == "" {
		return fmt.Errorf("region_name is required")
	}
	if config.AppID == 0 {
		return fmt.Errorf("app_id is required")
	}
	if config.DomainName == "" {
		return fmt.Errorf("domain_name is required")
	}
	if config.GrayRatio < 0 || config.GrayRatio > 100 {
		return fmt.Errorf("gray_ratio must be between 0 and 100")
	}

	// 首次灰度需要验证额外参数
	if config.TaskType == "first" {
		if config.TemplateID == "" {
			return fmt.Errorf("template_id is required for first gray release")
		}
		if config.InstallFromCloud && config.MarketName == "" {
			return fmt.Errorf("market_name is required when install_from_cloud is true")
		}
		// 首次灰度不允许100%，应该直接走部署逻辑
		if config.GrayRatio == 100 {
			return fmt.Errorf("first gray release does not support 100%% ratio, please use deployment task for full upgrade")
		}
	}

	// 后续灰度也需要 template_id
	if config.TaskType == "subsequent" {
		if config.TemplateID == "" {
			return fmt.Errorf("template_id is required for subsequent gray release")
		}
	}

	return nil
}
