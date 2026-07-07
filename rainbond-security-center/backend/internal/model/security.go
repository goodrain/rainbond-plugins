package model

type SeveritySummary struct {
	Total    int `json:"total"`
	Critical int `json:"critical"`
	High     int `json:"high"`
	Medium   int `json:"medium"`
	Low      int `json:"low"`
}

type ScanTrust struct {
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
	Summary         SeveritySummary  `json:"summary"`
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
	RegionName      string          `json:"region_name"`
	Total           int             `json:"total"`
	CoveredImages   int             `json:"covered_images"`
	CoveredServices int             `json:"covered_services"`
	Summary         SeveritySummary `json:"summary"`
}

type TeamSummaryList struct {
	Items []TeamSummary `json:"items"`
}

type SecurityIssue struct {
	ID               string                  `json:"id"`
	CVE              string                  `json:"cve"`
	PackageName      string                  `json:"package_name"`
	IssueType        string                  `json:"issue_type"`
	Image            string                  `json:"image"`
	TeamName         string                  `json:"team_name"`
	TeamNames        []string                `json:"team_names,omitempty"`
	TeamCount        int                     `json:"team_count,omitempty"`
	RegionName       string                  `json:"region_name"`
	Severity         string                  `json:"severity"`
	Count            int                     `json:"count"`
	Component        string                  `json:"component"`
	Title            string                  `json:"title,omitempty"`
	Description      string                  `json:"description,omitempty"`
	ResourceName     string                  `json:"resource_name,omitempty"`
	ResourceCount    int                     `json:"resource_count,omitempty"`
	Resources        []SecurityIssueResource `json:"resources,omitempty"`
	ServiceID        string                  `json:"service_id,omitempty"`
	InstalledVersion string                  `json:"installed_version,omitempty"`
	FixedVersion     string                  `json:"fixed_version,omitempty"`
	PrimaryURL       string                  `json:"primary_url,omitempty"`
	Suggestion       string                  `json:"suggestion"`
}

type SecurityIssueResource struct {
	TeamName     string `json:"team_name"`
	RegionName   string `json:"region_name"`
	ResourceName string `json:"resource_name"`
	Component    string `json:"component,omitempty"`
	Image        string `json:"image,omitempty"`
	ServiceID    string `json:"service_id,omitempty"`
	Count        int    `json:"count"`
}

type IssueList struct {
	Total int             `json:"total"`
	Items []SecurityIssue `json:"items"`
}

type IssueQuery struct {
	TeamName  string
	Component string
	Severity  string
	IssueType string
	Page      int
	PageSize  int
}

type ComponentReportQuery struct {
	TeamName     string
	RegionName   string
	ServiceAlias string
	ServiceID    string
}

type ComponentReport struct {
	TeamName     string          `json:"team_name"`
	RegionName   string          `json:"region_name"`
	ServiceAlias string          `json:"service_alias"`
	ServiceID    string          `json:"service_id,omitempty"`
	Component    string          `json:"component"`
	Summary      SeveritySummary `json:"summary"`
	Issues       []SecurityIssue `json:"issues"`
	ScanTrust    ScanTrust       `json:"scan_trust"`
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

type ScanRequest struct {
	Scope        string `json:"scope"`
	TeamName     string `json:"team_name,omitempty"`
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
	LoginCaptchaEnabled    bool `json:"login_captcha_enabled"`
	RegisterCaptchaEnabled bool `json:"register_captcha_enabled"`
	ResetCaptchaEnabled    bool `json:"reset_captcha_enabled"`
	LoginLimitEnabled      bool `json:"login_limit_enabled"`
}
