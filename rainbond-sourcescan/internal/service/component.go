package service

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
	"rainbond-sourcescan/internal/model"
	"rainbond-sourcescan/internal/repository"
	"rainbond-sourcescan/internal/sonarqube"
)

type ComponentService interface {
	EnableScan(componentID, componentName string) (*model.Component, error)
	DisableScan(componentID string) error
	GetScanStatus(componentID string) (*ComponentStatusResult, error)
	GetScanResult(componentID string) (*model.Component, error)
	GetScanReport(componentID string, page, pageSize int) (*ScanReportResult, error)
	UpdateScanStatus(componentID string) error
}

type ComponentStatusResult struct {
	ComponentID       string             `json:"component_id"`
	ComponentName     string             `json:"component_name"`
	Status            model.ScanStatus   `json:"status"`
	StatusDesc        string             `json:"status_desc"`
	QualityConditions []QualityCondition `json:"quality_conditions,omitempty"`
	UpdatedAt         string             `json:"updated_at"`
}

type QualityCondition struct {
	QualityMetric  string `json:"quality_metric"`
	ConditionType  string `json:"condition_type"`
	Condition      string `json:"condition"`
	ActualValue    string `json:"actual_value"`
	Status         string `json:"status"`
	MetricKey      string `json:"metric_key"`
	Comparator     string `json:"comparator"`
	ErrorThreshold string `json:"error_threshold"`
}

type ScanReportResult struct {
	QualityOverview  QualityOverview `json:"quality_overview"`
	IssueDetails     IssueDetails    `json:"issue_details"`
	LastScanTime     string          `json:"last_scan_time"`
}

type QualityOverview struct {
	Bugs              MetricCard `json:"bugs"`
	Vulnerabilities   MetricCard `json:"vulnerabilities"`
	CodeSmells        MetricCard `json:"code_smells"`
	DuplicationRate   MetricCard `json:"duplication_rate"`
}

type MetricCard struct {
	Value  string `json:"value"`
	Rating string `json:"rating"`
}

type IssueDetails struct {
	Total       int           `json:"total"`
	TotalEffort string        `json:"total_effort"`
	Page        int           `json:"page"`
	PageSize    int           `json:"page_size"`
	Issues      []IssueDetail `json:"issues"`
}

type IssueDetail struct {
	ID          string `json:"id"`
	File        string `json:"file"`
	Description string `json:"description"`
	Type        string `json:"type"`
	Severity    string `json:"severity"`
	Status      string `json:"status"`
	Effort      string `json:"effort"`
	Time        string `json:"time"`
	Line        string `json:"line"`
}

type componentService struct {
	repo      repository.ComponentRepository
	sqClient  *sonarqube.Client
}

func NewComponentService(repo repository.ComponentRepository, sqClient *sonarqube.Client) ComponentService {
	return &componentService{
		repo:     repo,
		sqClient: sqClient,
	}
}

func (s *componentService) EnableScan(componentID, componentName string) (*model.Component, error) {
	// Check if already exists
	existing, err := s.repo.FindByComponentID(componentID)
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, fmt.Errorf("failed to check existing component: %w", err)
	}

	if existing != nil {
		return nil, fmt.Errorf("component %s already has scan enabled", componentID)
	}

	component := &model.Component{
		ComponentID:         componentID,
		ComponentName:       componentName,
		SonarQubeProjectKey: componentID,
		Status:              model.ScanStatusPending,
	}

	if err := s.repo.Create(component); err != nil {
		return nil, fmt.Errorf("failed to create component: %w", err)
	}

	// Trigger initial status update
	_ = s.UpdateScanStatus(componentID)

	return component, nil
}

func (s *componentService) DisableScan(componentID string) error {
	// Check if exists
	_, err := s.repo.FindByComponentID(componentID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return fmt.Errorf("component %s not found", componentID)
		}
		return fmt.Errorf("failed to find component: %w", err)
	}

	if err := s.repo.DeleteByComponentID(componentID); err != nil {
		return fmt.Errorf("failed to delete component: %w", err)
	}

	return nil
}

func (s *componentService) GetScanStatus(componentID string) (*ComponentStatusResult, error) {
	component, err := s.repo.FindByComponentID(componentID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("component %s not found or scan not enabled", componentID)
		}
		return nil, fmt.Errorf("failed to find component: %w", err)
	}

	// Call SonarQube API to get latest status
	status, err := s.sqClient.GetProjectStatus(component.SonarQubeProjectKey)
	if err != nil {
		// If component exists but SonarQube project not found, return database status
		// This is the "waiting for scan" state, not "scan not enabled"
		statusDesc := getStatusDescription(component.Status)
		return &ComponentStatusResult{
			ComponentID:   component.ComponentID,
			ComponentName: component.ComponentName,
			Status:        component.Status,
			StatusDesc:    statusDesc,
			UpdatedAt:     component.UpdatedAt.Format("2006-01-02 15:04:05"),
		}, nil
	}

	// Map SonarQube quality gate status to our scan status
	var qualityConditions []QualityCondition
	switch status.ProjectStatus.Status {
	case sonarqube.QualityGateOK:
		component.Status = model.ScanStatusPassed
	case sonarqube.QualityGateError:
		component.Status = model.ScanStatusFailed
	default:
		component.Status = model.ScanStatusChecking
	}

	// Extract all quality conditions (both passed and failed)
	qualityConditions = extractQualityConditions(status.ProjectStatus.Conditions)

	// Update component status in database
	if err := s.repo.Update(component); err != nil {
		return nil, fmt.Errorf("failed to update component status: %w", err)
	}

	statusDesc := getStatusDescription(component.Status)

	result := &ComponentStatusResult{
		ComponentID:       component.ComponentID,
		ComponentName:     component.ComponentName,
		Status:            component.Status,
		StatusDesc:        statusDesc,
		QualityConditions: qualityConditions,
		UpdatedAt:         component.UpdatedAt.Format("2006-01-02 15:04:05"),
	}

	return result, nil
}

func (s *componentService) GetScanResult(componentID string) (*model.Component, error) {
	component, err := s.repo.FindByComponentID(componentID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("component %s not found or scan not enabled", componentID)
		}
		return nil, fmt.Errorf("failed to find component: %w", err)
	}

	return component, nil
}

func (s *componentService) GetScanReport(componentID string, page, pageSize int) (*ScanReportResult, error) {
	// Find component
	component, err := s.repo.FindByComponentID(componentID)
	if err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, fmt.Errorf("component %s not found or scan not enabled", componentID)
		}
		return nil, fmt.Errorf("failed to find component: %w", err)
	}

	// Get quality metrics
	metrics := []string{"bugs", "vulnerabilities", "code_smells", "duplicated_lines_density",
		"reliability_rating", "security_rating", "sqale_rating"}
	measures, err := s.sqClient.GetProjectMeasures(component.SonarQubeProjectKey, metrics)
	if err != nil {
		return nil, fmt.Errorf("failed to get project measures: %w", err)
	}

	// Get issues
	issuesResult, err := s.sqClient.SearchIssues(component.SonarQubeProjectKey, page, pageSize)
	if err != nil {
		return nil, fmt.Errorf("failed to search issues: %w", err)
	}

	// Build quality overview
	metricsMap := make(map[string]string)
	for _, measure := range measures.Component.Measures {
		metricsMap[measure.Metric] = measure.Value
	}

	// Helper function to get metric value with default
	getMetricValue := func(key, defaultValue string) string {
		if val, ok := metricsMap[key]; ok && val != "" {
			return val
		}
		return defaultValue
	}

	overview := QualityOverview{
		Bugs: MetricCard{
			Value:  getMetricValue("bugs", "0"),
			Rating: convertRating(getMetricValue("reliability_rating", "1.0")),
		},
		Vulnerabilities: MetricCard{
			Value:  getMetricValue("vulnerabilities", "0"),
			Rating: convertRating(getMetricValue("security_rating", "1.0")),
		},
		CodeSmells: MetricCard{
			Value:  getMetricValue("code_smells", "0"),
			Rating: convertRating(getMetricValue("sqale_rating", "1.0")),
		},
		DuplicationRate: MetricCard{
			Value:  getMetricValue("duplicated_lines_density", "0") + "%",
			Rating: calculateDuplicationRating(getMetricValue("duplicated_lines_density", "0")),
		},
	}

	// Build issue details
	issues := make([]IssueDetail, 0, len(issuesResult.Issues))
	for _, issue := range issuesResult.Issues {
		issues = append(issues, IssueDetail{
			ID:          issue.Key,
			File:        extractFileName(issue.Component),
			Description: issue.Message,
			Type:        translateIssueType(issue.Type),
			Severity:    translateSeverity(issue.Severity),
			Status:      translateStatus(issue.Status),
			Effort:      issue.Effort,
			Time:        formatTime(issue.CreationDate),
			Line:        fmt.Sprintf("L%d", issue.Line),
		})
	}

	details := IssueDetails{
		Total:       issuesResult.Paging.Total,
		TotalEffort: calculateTotalEffort(issuesResult.Issues),
		Page:        page,
		PageSize:    pageSize,
		Issues:      issues,
	}

	return &ScanReportResult{
		QualityOverview: overview,
		IssueDetails:    details,
		LastScanTime:    component.UpdatedAt.Format("2006-01-02 15:04:05"),
	}, nil
}

func (s *componentService) UpdateScanStatus(componentID string) error {
	component, err := s.repo.FindByComponentID(componentID)
	if err != nil {
		return fmt.Errorf("failed to find component: %w", err)
	}

	status, err := s.sqClient.GetProjectStatus(component.SonarQubeProjectKey)
	if err != nil {
		return fmt.Errorf("failed to get project status from SonarQube: %w", err)
	}

	// Map SonarQube quality gate status to our scan status
	switch status.ProjectStatus.Status {
	case sonarqube.QualityGateOK:
		component.Status = model.ScanStatusPassed
	case sonarqube.QualityGateError:
		component.Status = model.ScanStatusFailed
	default:
		component.Status = model.ScanStatusChecking
	}

	if err := s.repo.Update(component); err != nil {
		return fmt.Errorf("failed to update component status: %w", err)
	}

	return nil
}

func getStatusDescription(status model.ScanStatus) string {
	switch status {
	case model.ScanStatusPending:
		return "待检测"
	case model.ScanStatusChecking:
		return "检测中"
	case model.ScanStatusPassed:
		return "检测通过"
	case model.ScanStatusFailed:
		return "检测不通过"
	default:
		return "未知状态"
	}
}

func extractQualityConditions(conditions []sonarqube.Condition) []QualityCondition {
	var results []QualityCondition
	for _, condition := range conditions {
		metricName := getMetricName(condition.MetricKey)
		conditionType := getConditionType(condition.MetricKey)
		conditionDesc := formatCondition(condition.Comparator, condition.ErrorThreshold, condition.MetricKey)
		actualValue := formatActualValue(condition.ActualValue, condition.MetricKey)
		status := getConditionStatus(condition.Status)

		results = append(results, QualityCondition{
			QualityMetric:  metricName,
			ConditionType:  conditionType,
			Condition:      conditionDesc,
			ActualValue:    actualValue,
			Status:         status,
			MetricKey:      condition.MetricKey,
			Comparator:     condition.Comparator,
			ErrorThreshold: condition.ErrorThreshold,
		})
	}
	return results
}

func getConditionStatus(status string) string {
	switch status {
	case "OK":
		return "通过"
	case "ERROR":
		return "未通过"
	case "WARN":
		return "警告"
	default:
		return "未知"
	}
}

func getConditionType(metricKey string) string {
	if strings.HasPrefix(metricKey, "new_") {
		return "新代码条件"
	}
	return "总体代码条件"
}

func isPercentageMetric(metricKey string) bool {
	percentageMetrics := []string{"coverage", "density", "rating", "duplicated"}
	for _, keyword := range percentageMetrics {
		if strings.Contains(metricKey, keyword) {
			return true
		}
	}
	return false
}

func formatCondition(comparator, threshold, metricKey string) string {
	thresholdDisplay := threshold
	if isPercentageMetric(metricKey) {
		thresholdDisplay = threshold + "%"
	}

	switch comparator {
	case "LT":
		return fmt.Sprintf("低于 %s", thresholdDisplay)
	case "GT":
		return fmt.Sprintf("高于 %s", thresholdDisplay)
	case "EQ":
		return fmt.Sprintf("等于 %s", thresholdDisplay)
	case "NE":
		return fmt.Sprintf("不等于 %s", thresholdDisplay)
	default:
		return fmt.Sprintf("%s %s", comparator, thresholdDisplay)
	}
}

func formatActualValue(value, metricKey string) string {
	if isPercentageMetric(metricKey) {
		return value + "%"
	}
	return value
}


func convertRating(rating string) string {
	// SonarQube ratings: 1.0=A, 2.0=B, 3.0=C, 4.0=D, 5.0=E
	switch rating {
	case "1.0", "1":
		return "A"
	case "2.0", "2":
		return "B"
	case "3.0", "3":
		return "C"
	case "4.0", "4":
		return "D"
	case "5.0", "5":
		return "E"
	default:
		return "A"
	}
}

func calculateDuplicationRating(duplication string) string {
	// Convert string to float for comparison
	var dup float64
	fmt.Sscanf(duplication, "%f", &dup)

	if dup < 3 {
		return "A"
	} else if dup < 5 {
		return "B"
	} else if dup < 10 {
		return "C"
	} else if dup < 20 {
		return "D"
	}
	return "E"
}

func extractFileName(component string) string {
	// Extract filename from component path
	// e.g., "project:src/main/java/Example.java" -> "src/main/java/Example.java"
	parts := strings.SplitN(component, ":", 2)
	if len(parts) == 2 {
		return parts[1]
	}
	return component
}

func translateIssueType(issueType string) string {
	typeMap := map[string]string{
		"CODE_SMELL":        "Code Smell",
		"BUG":               "Bug",
		"VULNERABILITY":     "Vulnerability",
		"SECURITY_HOTSPOT": "Security Hotspot",
	}
	if translated, ok := typeMap[issueType]; ok {
		return translated
	}
	return issueType
}

func translateSeverity(severity string) string {
	severityMap := map[string]string{
		"BLOCKER":  "Blocker",
		"CRITICAL": "Critical",
		"MAJOR":    "Major",
		"MINOR":    "Minor",
		"INFO":     "Info",
	}
	if translated, ok := severityMap[severity]; ok {
		return translated
	}
	return severity
}

func translateStatus(status string) string {
	statusMap := map[string]string{
		"OPEN":      "Open",
		"CONFIRMED": "Confirmed",
		"REOPENED":  "Reopened",
		"RESOLVED":  "Resolved",
		"CLOSED":    "Closed",
		"TO_REVIEW": "To Review",
		"IN_REVIEW": "In Review",
		"REVIEWED":  "Reviewed",
	}
	if translated, ok := statusMap[status]; ok {
		return translated
	}
	return status
}

func formatTime(timeStr string) string {
	// SonarQube returns time in format: 2025-12-26T07:52:11+0000
	// Try multiple formats
	formats := []string{
		"2006-01-02T15:04:05-0700",  // SonarQube format
		time.RFC3339,                 // Standard format
		"2006-01-02T15:04:05Z",      // UTC format
	}

	for _, format := range formats {
		if t, err := time.Parse(format, timeStr); err == nil {
			return t.Format("2006-01-02")
		}
	}

	// If all parsing fails, return original string
	return timeStr
}

func calculateTotalEffort(issues []sonarqube.Issue) string {
	totalMinutes := 0
	for _, issue := range issues {
		totalMinutes += parseEffort(issue.Effort)
	}

	// Convert to days
	if totalMinutes < 60 {
		return fmt.Sprintf("%dmin", totalMinutes)
	} else if totalMinutes < 480 {
		return fmt.Sprintf("%dh", totalMinutes/60)
	}
	return fmt.Sprintf("%dd", totalMinutes/(8*60))
}

func parseEffort(effort string) int {
	// Parse effort strings like "5min", "1h", "1d", "1h54min", "6h7min"
	totalMinutes := 0

	// Extract days
	if strings.Contains(effort, "d") {
		var days int
		fmt.Sscanf(effort, "%dd", &days)
		totalMinutes += days * 8 * 60
		effort = strings.Split(effort, "d")[1] // Remove days part
	}

	// Extract hours
	if strings.Contains(effort, "h") {
		var hours int
		fmt.Sscanf(effort, "%dh", &hours)
		totalMinutes += hours * 60
		parts := strings.Split(effort, "h")
		if len(parts) > 1 {
			effort = parts[1] // Remove hours part
		}
	}

	// Extract minutes
	if strings.Contains(effort, "min") {
		var minutes int
		fmt.Sscanf(effort, "%dmin", &minutes)
		totalMinutes += minutes
	}

	return totalMinutes
}

func getMetricName(metricKey string) string {
	metricNames := map[string]string{
		// 新代码指标
		"new_reliability_rating":         "可靠性等级",
		"new_security_rating":            "安全性等级",
		"new_maintainability_rating":     "可维护性等级",
		"new_coverage":                   "单元测试覆盖率",
		"new_duplicated_lines_density":   "代码重复率",
		"new_security_hotspots_reviewed": "安全热点审查率",
		"new_line_coverage":              "行覆盖率",
		"new_branch_coverage":            "分支覆盖率",
		"new_bugs":                       "Bug数量",
		"new_vulnerabilities":            "漏洞数量",
		"new_code_smells":                "代码异味数量",
		"new_security_hotspots":          "安全热点数量",
		"new_blocker_violations":         "阻断级别问题数量",
		"new_critical_violations":        "严重级别问题数量",
		"new_major_violations":           "主要级别问题数量",
		"new_minor_violations":           "次要级别问题数量",
		"new_info_violations":            "提示级别问题数量",

		// 总体指标
		"reliability_rating":         "可靠性等级",
		"security_rating":            "安全性等级",
		"sqale_rating":               "可维护性等级",
		"coverage":                   "单元测试覆盖率",
		"line_coverage":              "行覆盖率",
		"branch_coverage":            "分支覆盖率",
		"duplicated_lines_density":   "代码重复率",
		"bugs":                       "Bug数量",
		"vulnerabilities":            "漏洞数量",
		"code_smells":                "代码异味数量",
		"security_hotspots":          "安全热点数量",
		"blocker_violations":         "阻断级别问题数量",
		"critical_violations":        "严重级别问题数量",
		"major_violations":           "主要级别问题数量",
		"minor_violations":           "次要级别问题数量",
		"info_violations":            "提示级别问题数量",

		// 其他常用指标
		"ncloc":                      "代码行数",
		"complexity":                 "复杂度",
		"cognitive_complexity":       "认知复杂度",
		"comment_lines_density":      "注释率",
		"duplicated_blocks":          "重复块数量",
		"duplicated_files":           "重复文件数量",
		"duplicated_lines":           "重复行数",
		"sqale_index":                "技术债务",
		"sqale_debt_ratio":           "技术债务率",
		"alert_status":               "质量门状态",
		"quality_gate_details":       "质量门详情",
	}

	if name, ok := metricNames[metricKey]; ok {
		return name
	}
	return metricKey
}
