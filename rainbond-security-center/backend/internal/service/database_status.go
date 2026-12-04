package service

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/goodrain/rainbond-security-center/backend/internal/model"
)

const databaseStatusMaxBody = 64 * 1024

type DatabaseStatusReader interface {
	Read(context.Context) model.DatabaseStatus
}

type TrivyDatabaseStatusReader struct {
	endpoint string
	client   *http.Client
	now      func() time.Time
}

// NewTrivyDatabaseStatusReader uses Trivy's existing read-only /version endpoint.
// The address is deployment configuration, never a request parameter.
func NewTrivyDatabaseStatusReader(serverURL string) *TrivyDatabaseStatusReader {
	reader := &TrivyDatabaseStatusReader{
		client: &http.Client{
			Timeout: 3 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
		now: time.Now,
	}
	address, err := url.Parse(strings.TrimSpace(serverURL))
	if err != nil || address.Host == "" || address.User != nil || address.RawQuery != "" || address.Fragment != "" ||
		(address.Scheme != "http" && address.Scheme != "https") {
		return reader
	}
	address.Path = strings.TrimRight(address.Path, "/") + "/version"
	address.RawPath = ""
	reader.endpoint = address.String()
	return reader
}

func (r *TrivyDatabaseStatusReader) Read(ctx context.Context) model.DatabaseStatus {
	if r.endpoint == "" {
		return model.DatabaseStatus{Status: "unknown", Message: "未配置漏洞库状态服务"}
	}
	unavailable := model.DatabaseStatus{Status: "unavailable", Message: "暂时无法读取漏洞库信息，请稍后刷新状态"}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.endpoint, nil)
	if err != nil {
		return unavailable
	}
	req.Header.Set("Accept", "application/json")
	res, err := r.client.Do(req)
	if err != nil {
		return unavailable
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return unavailable
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, databaseStatusMaxBody+1))
	if err != nil || len(body) > databaseStatusMaxBody {
		return unavailable
	}
	var info struct {
		Version         string `json:"Version"`
		VulnerabilityDB *struct {
			UpdatedAt    time.Time `json:"UpdatedAt"`
			DownloadedAt time.Time `json:"DownloadedAt"`
			NextUpdate   time.Time `json:"NextUpdate"`
		} `json:"VulnerabilityDB"`
	}
	if err := json.Unmarshal(body, &info); err != nil {
		return unavailable
	}
	status := model.DatabaseStatus{Status: "unknown", ScannerVersion: info.Version, Message: "扫描服务尚未提供漏洞库更新时间"}
	db := info.VulnerabilityDB
	if db == nil || db.UpdatedAt.IsZero() {
		return status
	}
	now := r.now()
	if db.UpdatedAt.After(now.Add(5*time.Minute)) || (!db.NextUpdate.IsZero() && db.NextUpdate.Before(db.UpdatedAt)) {
		status.Message = "漏洞库时间异常，请检查扫描服务时钟"
		return status
	}
	status.UpdatedAt = &db.UpdatedAt
	if !db.DownloadedAt.IsZero() {
		status.DownloadedAt = &db.DownloadedAt
	}
	if db.NextUpdate.IsZero() {
		status.Message = "已取得漏洞库更新时间，更新计划未知"
		return status
	}
	status.NextUpdate = &db.NextUpdate
	if !db.NextUpdate.After(now) {
		status.Status = "update_due"
		status.Message = "已到建议更新时间，请检查漏洞库同步状态"
		return status
	}
	status.Status = "available"
	status.Message = "已读取当前在用漏洞库的更新时间和本地同步时间"
	return status
}

func (s *TrivySecurityService) GetDatabaseStatus(ctx context.Context) model.DatabaseStatus {
	if s.opts.DatabaseStatusReader == nil {
		return model.DatabaseStatus{Status: "unknown", Message: "未配置漏洞库状态服务"}
	}
	return s.opts.DatabaseStatusReader.Read(ctx)
}

func (s *MockSecurityService) GetDatabaseStatus(context.Context) model.DatabaseStatus {
	return model.DatabaseStatus{Status: "unknown", Message: "尚未连接实际漏洞库状态服务"}
}
