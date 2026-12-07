package model

import "time"

// DatabaseStatus describes the database actually loaded by the scanning service.
// UpdatedAt is the database publication time; DownloadedAt is the local sync time.
type DatabaseStatus struct {
	Status         string     `json:"status"`
	UpdatedAt      *time.Time `json:"updated_at,omitempty"`
	DownloadedAt   *time.Time `json:"downloaded_at,omitempty"`
	NextUpdate     *time.Time `json:"next_update,omitempty"`
	ScannerVersion string     `json:"scanner_version,omitempty"`
	Message        string     `json:"message"`
}

type SeveritySummary struct {
	Total    int `json:"total"`
	Critical int `json:"critical"`
	High     int `json:"high"`
	Medium   int `json:"medium"`
	Low      int `json:"low"`
}

type SeverityWeights struct {
	Critical int `json:"critical"`
	High     int `json:"high"`
	Medium   int `json:"medium"`
	Low      int `json:"low"`
}

type ScoreDetail struct {
	Formula         string          `json:"formula"`
	BaseScore       int             `json:"base_score"`
	MinScore        int             `json:"min_score"`
	MaxScore        int             `json:"max_score"`
	AssetCount      int             `json:"asset_count"`
	WeightedRisk    int             `json:"weighted_risk"`
	DeductionFactor int             `json:"deduction_factor"`
	Deduction       int             `json:"deduction"`
	RiskDensity     float64         `json:"risk_density"`
	SeverityWeights SeverityWeights `json:"severity_weights"`
	Description     string          `json:"description"`
}

type TeamIdentity struct {
	TeamName        string `json:"team_name"`
	TeamAlias       string `json:"team_alias,omitempty"`
	TeamDisplayName string `json:"team_display_name,omitempty"`
	Namespace       string `json:"namespace"`
}

type TeamScope struct {
	Teams  []TeamIdentity `json:"teams"`
	Strict bool           `json:"strict,omitempty"`
}

type ScanTrust struct {
	SnapshotID     string `json:"snapshot_id,omitempty"`
	Coverage       string `json:"coverage,omitempty"`
	Status         string `json:"status"`
	LastFinishedAt string `json:"last_finished_at"`
	Duration       string `json:"duration"`
	Source         string `json:"source"`
	SyncText       string `json:"sync_text"`
}

type SecurityDomain struct {
	Key         string `json:"key"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Status      string `json:"status"`
	Primary     Metric `json:"primary"`
	Secondary   Metric `json:"secondary"`
	Footer      string `json:"footer"`
	Color       string `json:"color"`
}

type Metric struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

type PlatformReport struct {
	Score           int              `json:"score"`
	ScoreLevel      string           `json:"score_level"`
	ScoreDetail     ScoreDetail      `json:"score_detail"`
	Summary         SeveritySummary  `json:"summary"`
	ImageSummary    SeveritySummary  `json:"image_summary"`
	RuntimeSummary  SeveritySummary  `json:"runtime_summary"`
	CoveredImages   int              `json:"covered_images"`
	CoveredServices int              `json:"covered_services"`
	NetworkPolicies int              `json:"network_policies"`
	AffectedTeams   int              `json:"affected_teams"`
	Domains         []SecurityDomain `json:"domains"`
	ScanTrust       ScanTrust        `json:"scan_trust"`
}

type TeamSummary struct {
	Rank            int             `json:"rank"`
	TeamName        string          `json:"team_name"`
	TeamDisplayName string          `json:"team_display_name,omitempty"`
	RegionName      string          `json:"region_name"`
	Total           int             `json:"total"`
	CoveredImages   int             `json:"covered_images"`
	CoveredServices int             `json:"covered_services"`
	Summary         SeveritySummary `json:"summary"`
}

type TeamSummaryList struct {
	SnapshotID string        `json:"snapshot_id,omitempty"`
	Items      []TeamSummary `json:"items"`
}

type ReportEvidence struct {
	Namespace        string `json:"namespace"`
	ReportName       string `json:"report_name"`
	ReportType       string `json:"report_type"`
	UpdatedAt        string `json:"updated_at"`
	ImageDigest      string `json:"image_digest,omitempty"`
	ResourceStatus   string `json:"resource_status"`
	InstalledVersion string `json:"installed_version,omitempty"`
	FixedVersion     string `json:"fixed_version,omitempty"`
}

type SecurityIssue struct {
	Evidence             []ReportEvidence        `json:"evidence,omitempty"`
	ID                   string                  `json:"id"`
	CVE                  string                  `json:"cve"`
	PackageName          string                  `json:"package_name"`
	IssueType            string                  `json:"issue_type"`
	Image                string                  `json:"image"`
	TeamName             string                  `json:"team_name"`
	TeamDisplayName      string                  `json:"team_display_name,omitempty"`
	TeamNames            []string                `json:"team_names,omitempty"`
	TeamDisplayNames     []string                `json:"team_display_names,omitempty"`
	TeamCount            int                     `json:"team_count,omitempty"`
	RegionName           string                  `json:"region_name"`
	Severity             string                  `json:"severity"`
	Count                int                     `json:"count"`
	Component            string                  `json:"component"`
	ComponentDisplayName string                  `json:"component_display_name,omitempty"`
	Title                string                  `json:"title,omitempty"`
	Description          string                  `json:"description,omitempty"`
	ResourceName         string                  `json:"resource_name,omitempty"`
	ResourceKind         string                  `json:"resource_kind,omitempty"`
	K8sResourceName      string                  `json:"k8s_resource_name,omitempty"`
	ResourceCount        int                     `json:"resource_count,omitempty"`
	Resources            []SecurityIssueResource `json:"resources,omitempty"`
	AppID                string                  `json:"app_id,omitempty"`
	ServiceID            string                  `json:"service_id,omitempty"`
	InstalledVersion     string                  `json:"installed_version,omitempty"`
	FixedVersion         string                  `json:"fixed_version,omitempty"`
	PrimaryURL           string                  `json:"primary_url,omitempty"`
	Suggestion           string                  `json:"suggestion"`
	ImageVerification    *ImageVerification      `json:"image_verification,omitempty"`
}

type ImageVerification struct {
	Status         string `json:"status"`
	ScanImage      string `json:"scan_image,omitempty"`
	ScanDigest     string `json:"scan_digest,omitempty"`
	SpecImage      string `json:"spec_image,omitempty"`
	RuntimeImage   string `json:"runtime_image,omitempty"`
	RuntimeImageID string `json:"runtime_image_id,omitempty"`
}

type SecurityIssueResource struct {
	Evidence             []ReportEvidence   `json:"evidence,omitempty"`
	TeamName             string             `json:"team_name"`
	TeamDisplayName      string             `json:"team_display_name,omitempty"`
	RegionName           string             `json:"region_name"`
	ResourceName         string             `json:"resource_name"`
	ResourceKind         string             `json:"resource_kind,omitempty"`
	K8sResourceName      string             `json:"k8s_resource_name,omitempty"`
	Component            string             `json:"component,omitempty"`
	ComponentDisplayName string             `json:"component_display_name,omitempty"`
	Image                string             `json:"image,omitempty"`
	AppID                string             `json:"app_id,omitempty"`
	ServiceID            string             `json:"service_id,omitempty"`
	Count                int                `json:"count"`
	ImageVerification    *ImageVerification `json:"image_verification,omitempty"`
}

type IssueList struct {
	SnapshotID string          `json:"snapshot_id,omitempty"`
	Total      int             `json:"total"`
	Items      []SecurityIssue `json:"items"`
}

type IssueQuery struct {
	TeamName  string
	Component string
	Keyword   string
	Severity  string
	IssueType string
	Page      int
	PageSize  int
}

type ComponentReportQuery struct {
	TeamName     string
	Namespace    string
	RegionName   string
	ServiceAlias string
	ServiceID    string
}

type ComponentReport struct {
	TeamName       string          `json:"team_name"`
	RegionName     string          `json:"region_name"`
	ServiceAlias   string          `json:"service_alias"`
	ServiceID      string          `json:"service_id,omitempty"`
	Component      string          `json:"component"`
	Summary        SeveritySummary `json:"summary"`
	Issues         []SecurityIssue `json:"issues"`
	ImageScanned   bool            `json:"image_scanned"`
	RuntimeScanned bool            `json:"runtime_scanned"`
	ScanTrust      ScanTrust       `json:"scan_trust"`
}

type ComponentNetworkPolicyQuery struct {
	TeamName     string
	RegionName   string
	ServiceAlias string
	ServiceID    string
}

type NetworkPolicyRule struct {
	ID        string `json:"id,omitempty"`
	Peer      string `json:"peer"`
	Port      int    `json:"port"`
	Origin    string `json:"origin,omitempty"`
	Removable bool   `json:"removable"`
}

type ComponentNetworkPolicy struct {
	TeamName      string              `json:"team_name"`
	RegionName    string              `json:"region_name"`
	ServiceAlias  string              `json:"service_alias"`
	ServiceID     string              `json:"service_id,omitempty"`
	Component     string              `json:"component"`
	Namespace     string              `json:"namespace,omitempty"`
	PolicyName    string              `json:"policy_name,omitempty"`
	Enabled       bool                `json:"enabled"`
	InboundRules  []NetworkPolicyRule `json:"inbound_rules"`
	OutboundRules []NetworkPolicyRule `json:"outbound_rules"`
}

type ComponentNetworkPolicyUpdate struct {
	Query         ComponentNetworkPolicyQuery
	Enabled       bool                `json:"enabled"`
	InboundRules  []NetworkPolicyRule `json:"inbound_rules"`
	OutboundRules []NetworkPolicyRule `json:"outbound_rules"`
}

type ComponentNetworkPolicyDependencySync struct {
	Query         ComponentNetworkPolicyQuery
	InboundRules  []NetworkPolicyRule `json:"inbound_rules"`
	OutboundRules []NetworkPolicyRule `json:"outbound_rules"`
}

type ScanRequest struct {
	Scope        string `json:"scope"`
	TeamName     string `json:"team_name,omitempty"`
	Namespace    string `json:"namespace,omitempty"`
	RegionName   string `json:"region_name,omitempty"`
	ServiceAlias string `json:"service_alias,omitempty"`
	ServiceID    string `json:"service_id,omitempty"`
}

type ScanTask struct {
	ScanID    string `json:"scan_id"`
	Scope     string `json:"scope"`
	Status    string `json:"status"`
	StartedAt string `json:"started_at"`
}

type ScanHistoryItem struct {
	SnapshotID string          `json:"snapshot_id,omitempty"`
	ScanID     string          `json:"scan_id"`
	FinishedAt string          `json:"finished_at"`
	Score      int             `json:"score"`
	Summary    SeveritySummary `json:"summary"`
	Status     string          `json:"status"`
	Duration   string          `json:"duration"`
}

type ScanHistory struct {
	Items []ScanHistoryItem `json:"items"`
}

type SecurityConfig struct {
	LoginCaptchaEnabled bool `json:"login_captcha_enabled"`
	LoginLimitEnabled   bool `json:"login_limit_enabled"`
}
