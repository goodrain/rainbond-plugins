package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"github.com/sirupsen/logrus"
)

// RainbondService Rainbond API 服务
// 负责调用 Rainbond API 获取灰度发布信息
type RainbondService struct {
	config     *utils.Config
	httpClient *http.Client
}

// NewRainbondService 创建 Rainbond 服务实例
func NewRainbondService(config *utils.Config) *RainbondService {
	return &RainbondService{
		config: config,
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// ServiceMapping 服务映射关系
type ServiceMapping struct {
	OriginalServiceID    string `json:"original_service_id"`
	OriginalServiceCname string `json:"original_service_cname"`
	OriginalServiceAlias string `json:"original_service_alias"`
	GrayServiceID        string `json:"gray_service_id"`
	GrayServiceCname     string `json:"gray_service_cname"`
	GrayServiceAlias     string `json:"gray_service_alias"`
}

// GrayReleaseItem 灰度发布记录项
type GrayReleaseItem struct {
	ID              int              `json:"id"`
	AppID           int              `json:"app_id"`
	AppName         string           `json:"app_name"`
	TemplateID      string           `json:"template_id"`
	TemplateName    string           `json:"template_name"`
	TemplateVersion string           `json:"template_version"`
	DomainName      string           `json:"domain_name"`
	GrayRatio       int              `json:"gray_ratio"`
	Status          string           `json:"status"`
	ServiceMappings []ServiceMapping `json:"service_mappings"`
	TeamID          string           `json:"team_id"`
	CreateTime      string           `json:"create_time"`
	UpdateTime      string           `json:"update_time"`
}

// GrayReleaseListResponse Rainbond 灰度发布列表响应
type GrayReleaseListResponse struct {
	Code    int             `json:"code"`
	Msg     string          `json:"msg"`
	MsgShow string          `json:"msg_show"`
	Data    GrayReleaseData `json:"data"`
}

// GrayReleaseData 灰度发布数据
type GrayReleaseData struct {
	Bean interface{}       `json:"bean"`
	List []GrayReleaseItem `json:"list"`
}

// GetGrayReleases 获取灰度发布列表
func (s *RainbondService) GetGrayReleases(ctx context.Context, status string) (*GrayReleaseListResponse, error) {
	logrus.Infof("=== RainbondService.GetGrayReleases Start ===")
	logrus.Infof("Input param - status: '%s'", status)

	// 构建 URL
	url := fmt.Sprintf("%s/openapi/v1/gray-releases",
		s.config.Rainbond.APIBaseURL,
	)

	// 添加查询参数
	if status != "" {
		url += fmt.Sprintf("?status=%s", status)
	}

	logrus.Infof("Final URL: %s", url)
	logrus.Infof("API BaseURL: %s", s.config.Rainbond.APIBaseURL)
	logrus.Infof("Token prefix: %s", s.config.Rainbond.Token[:20]+"...")

	// 创建请求
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		logrus.Errorf("Failed to create HTTP request: %v", err)
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	// 设置请求头
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", s.config.Rainbond.Token)

	logrus.Infof("Sending HTTP request to Rainbond API...")

	// 发送请求
	resp, err := s.httpClient.Do(req)
	if err != nil {
		logrus.Errorf("HTTP request failed: %v", err)
		return nil, fmt.Errorf("failed to send request: %w", err)
	}
	defer resp.Body.Close()

	logrus.Infof("HTTP response received - Status: %d", resp.StatusCode)

	// 读取响应
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		logrus.Errorf("Failed to read response body: %v", err)
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	logrus.Infof("Response body length: %d bytes", len(body))
	logrus.Infof("Response body: %s", string(body))

	// 解析响应
	var response GrayReleaseListResponse
	if err := json.Unmarshal(body, &response); err != nil {
		logrus.Errorf("Failed to parse JSON response: %v", err)
		logrus.Errorf("Raw body: %s", string(body))
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	logrus.Infof("Parsed response - Code: %d, Msg: %s, MsgShow: %s", response.Code, response.Msg, response.MsgShow)

	// 检查业务错误码
	if response.Code != 200 {
		logrus.Errorf("Rainbond API returned error code: %d", response.Code)
		return nil, fmt.Errorf("Rainbond API error: code=%d, msg=%s, msg_show=%s",
			response.Code, response.Msg, response.MsgShow)
	}

	logrus.Infof("Gray releases count: %d", len(response.Data.List))
	logrus.Infof("=== RainbondService.GetGrayReleases End ===")

	return &response, nil
}
