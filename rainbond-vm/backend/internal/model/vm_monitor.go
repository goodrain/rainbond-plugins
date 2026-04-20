package model

// VMMonitorQueryRangeRequest describes a normalized VM monitor range query.
type VMMonitorQueryRangeRequest struct {
	TeamName     string `json:"team_name,omitempty"`
	RegionName   string `json:"region_name,omitempty"`
	ServiceAlias string `json:"service_alias"`
	MetricKey    string `json:"metric_key"`
	Start        int64  `json:"start"`
	End          int64  `json:"end"`
	Step         string `json:"step"`
}

// VMMonitorSeries represents one chart series with timestamp-value points.
type VMMonitorSeries struct {
	Name   string       `json:"name"`
	Points [][2]float64 `json:"points"`
}

// VMMonitorQueryRangeResponse is the API-facing normalized chart payload.
type VMMonitorQueryRangeResponse struct {
	MetricKey string            `json:"metric_key"`
	Title     string            `json:"title"`
	Unit      string            `json:"unit"`
	Series    []VMMonitorSeries `json:"series"`
}
