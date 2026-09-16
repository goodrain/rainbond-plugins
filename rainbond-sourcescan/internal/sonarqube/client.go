package sonarqube

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type Client struct {
	baseURL string
	token   string
	client  *http.Client
}

type QualityGateStatus string

const (
	QualityGateOK    QualityGateStatus = "OK"
	QualityGateError QualityGateStatus = "ERROR"
	QualityGateWarn  QualityGateStatus = "WARN"
)

type ProjectStatus struct {
	ProjectStatus struct {
		Status     QualityGateStatus `json:"status"`
		Conditions []Condition       `json:"conditions"`
	} `json:"projectStatus"`
}

type Condition struct {
	Status         string `json:"status"`
	MetricKey      string `json:"metricKey"`
	Comparator     string `json:"comparator"`
	ErrorThreshold string `json:"errorThreshold"`
	ActualValue    string `json:"actualValue"`
}

type Measure struct {
	Metric string `json:"metric"`
	Value  string `json:"value"`
}

type ComponentMeasures struct {
	Component struct {
		Key      string    `json:"key"`
		Name     string    `json:"name"`
		Measures []Measure `json:"measures"`
	} `json:"component"`
}

type Issue struct {
	Key         string   `json:"key"`
	Rule        string   `json:"rule"`
	Severity    string   `json:"severity"`
	Component   string   `json:"component"`
	Project     string   `json:"project"`
	Line        int      `json:"line"`
	Message     string   `json:"message"`
	Status      string   `json:"status"`
	Type        string   `json:"type"`
	Effort      string   `json:"effort"`
	CreationDate string  `json:"creationDate"`
	UpdateDate   string  `json:"updateDate"`
	Tags        []string `json:"tags"`
}

type IssuesSearchResult struct {
	Total  int     `json:"total"`
	P      int     `json:"p"`
	Ps     int     `json:"ps"`
	Issues []Issue `json:"issues"`
	Paging struct {
		PageIndex int `json:"pageIndex"`
		PageSize  int `json:"pageSize"`
		Total     int `json:"total"`
	} `json:"paging"`
}

func NewClient(baseURL, token string) *Client {
	return &Client{
		baseURL: baseURL,
		token:   token,
		client: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

func (c *Client) GetProjectStatus(projectKey string) (*ProjectStatus, error) {
	endpoint := fmt.Sprintf("%s/api/qualitygates/project_status", c.baseURL)
	params := url.Values{}
	params.Add("projectKey", projectKey)

	var result ProjectStatus
	if err := c.doRequest("GET", endpoint, params, &result); err != nil {
		return nil, err
	}

	return &result, nil
}

func (c *Client) GetProjectMeasures(projectKey string, metrics []string) (*ComponentMeasures, error) {
	endpoint := fmt.Sprintf("%s/api/measures/component", c.baseURL)
	params := url.Values{}
	params.Add("component", projectKey)

	// SonarQube API expects comma-separated metric keys in a single parameter
	if len(metrics) > 0 {
		params.Add("metricKeys", strings.Join(metrics, ","))
	}

	var result ComponentMeasures
	if err := c.doRequest("GET", endpoint, params, &result); err != nil {
		return nil, err
	}

	return &result, nil
}

func (c *Client) SearchIssues(projectKey string, page, pageSize int) (*IssuesSearchResult, error) {
	endpoint := fmt.Sprintf("%s/api/issues/search", c.baseURL)
	params := url.Values{}
	params.Add("componentKeys", projectKey)
	params.Add("p", fmt.Sprintf("%d", page))
	params.Add("ps", fmt.Sprintf("%d", pageSize))
	params.Add("resolved", "false") // Only get unresolved issues

	var result IssuesSearchResult
	if err := c.doRequest("GET", endpoint, params, &result); err != nil {
		return nil, err
	}

	return &result, nil
}

func (c *Client) doRequest(method, endpoint string, params url.Values, result interface{}) error {
	reqURL := endpoint
	if len(params) > 0 {
		reqURL = fmt.Sprintf("%s?%s", endpoint, params.Encode())
	}

	req, err := http.NewRequest(method, reqURL, nil)
	if err != nil {
		return fmt.Errorf("failed to create request: %w", err)
	}

	// Set authentication
	req.SetBasicAuth(c.token, "")
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("failed to do request: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("request failed with status %d: %s", resp.StatusCode, string(body))
	}

	if err := json.NewDecoder(resp.Body).Decode(result); err != nil {
		return fmt.Errorf("failed to decode response: %w", err)
	}

	return nil
}
