package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/goodrain/rainbond-vm/backend/internal/model"
	"github.com/sirupsen/logrus"
)

const defaultPrometheusURL = "http://rbd-monitor.rbd-system.svc.cluster.local:9999"

var ErrUnknownMetricKey = errors.New("unknown vm monitor metric key")

const excludedFilesystemTypesRegex = `[cC][dD][fF][sS]|[uU][dD][fF]|[iI][sS][oO]9660|squashfs|cramfs|tmpfs|devtmpfs|proc|sysfs|selinuxfs|securityfs|pstore|debugfs|tracefs|configfs|binfmt_misc|bpf|devpts|mqueue|nsfs|rpc_pipefs|ramfs|rootfs|overlay|cgroup.*|fuse\\..*|fusectl`
const excludedStorageDrivesRegex = `rainbond-env|vm-cfg-.*`

type vmMetricDefinition struct {
	Title         string
	Unit          string
	Query         func(filter string) string
	FallbackQuery func(filter string) string
}

var vmMetricDefinitions = map[string]vmMetricDefinition{
	"cpu_usage": {
		Title: "CPU使用量",
		Unit:  "cores",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_cpu_usage_seconds_total{%s}[5m])) by (name, namespace)`, filter)
		},
	},
	"memory_used": {
		Title: "内存使用量",
		Unit:  "bytes",
		Query: func(filter string) string {
			return fmt.Sprintf(`vmi:kubevirt_vmi_memory_used_bytes:sum{%s}`, filter)
		},
		FallbackQuery: func(filter string) string {
			return fmt.Sprintf(`kubevirt_vmi_memory_available_bytes{%[1]s} - kubevirt_vmi_memory_usable_bytes{%[1]s}`, filter)
		},
	},
	"network_receive": {
		Title: "传入流量",
		Unit:  "B/s",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_network_receive_bytes_total{%s}[5m])) by (name, namespace, interface)`, filter)
		},
	},
	"network_transmit": {
		Title: "传出流量",
		Unit:  "B/s",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_network_transmit_bytes_total{%s}[5m])) by (name, namespace, interface)`, filter)
		},
	},
	"storage_read_bytes": {
		Title: "磁盘读流量",
		Unit:  "B/s",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_storage_read_traffic_bytes_total{%s}[5m])) by (name, namespace, drive)`, buildStorageMetricFilter(filter))
		},
	},
	"storage_write_bytes": {
		Title: "磁盘写流量",
		Unit:  "B/s",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_storage_write_traffic_bytes_total{%s}[5m])) by (name, namespace, drive)`, buildStorageMetricFilter(filter))
		},
	},
	"storage_read_iops": {
		Title: "读IOPS",
		Unit:  "ops/s",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_storage_iops_read_total{%s}[5m])) by (name, namespace, drive)`, buildStorageMetricFilter(filter))
		},
	},
	"storage_write_iops": {
		Title: "写IOPS",
		Unit:  "ops/s",
		Query: func(filter string) string {
			return fmt.Sprintf(`sum(rate(kubevirt_vmi_storage_iops_write_total{%s}[5m])) by (name, namespace, drive)`, buildStorageMetricFilter(filter))
		},
	},
	"filesystem_used_bytes": {
		Title: "文件系统使用量",
		Unit:  "bytes",
		Query: func(filter string) string {
			return fmt.Sprintf(`kubevirt_vmi_filesystem_used_bytes{%s}`, buildFilesystemMetricFilter(filter))
		},
	},
	"filesystem_usage_percent": {
		Title: "文件系统使用率",
		Unit:  "%",
		Query: func(filter string) string {
			filesystemFilter := buildFilesystemMetricFilter(filter)
			return fmt.Sprintf(`100 * kubevirt_vmi_filesystem_used_bytes{%[1]s} / kubevirt_vmi_filesystem_capacity_bytes{%[1]s}`, filesystemFilter)
		},
	},
}

// VMMonitorServiceConfig holds dependencies for VM monitor querying.
type VMMonitorServiceConfig struct {
	PrometheusURL string
	HTTPClient    *http.Client
	Logger        *logrus.Logger
}

// VMMonitorService queries Prometheus-backed VM monitoring data.
type VMMonitorService struct {
	prometheusURL string
	httpClient    *http.Client
	logger        *logrus.Logger
}

// NewVMMonitorService creates a new VM monitor service.
func NewVMMonitorService(cfg VMMonitorServiceConfig) *VMMonitorService {
	promURL := strings.TrimRight(cfg.PrometheusURL, "/")
	if promURL == "" {
		promURL = strings.TrimRight(os.Getenv("PROMETHEUS_URL"), "/")
	}
	if promURL == "" {
		promURL = defaultPrometheusURL
	}

	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 10 * time.Second}
	}

	logger := cfg.Logger
	if logger == nil {
		logger = logrus.New()
	}

	return &VMMonitorService{
		prometheusURL: promURL,
		httpClient:    httpClient,
		logger:        logger,
	}
}

// QueryRange queries VM monitoring data for the given metric key and time range.
func (s *VMMonitorService) QueryRange(ctx context.Context, req model.VMMonitorQueryRangeRequest) (model.VMMonitorQueryRangeResponse, error) {
	definition, ok := vmMetricDefinitions[req.MetricKey]
	if !ok {
		return model.VMMonitorQueryRangeResponse{}, ErrUnknownMetricKey
	}

	filter := buildVMServiceAliasFilter(req.ServiceAlias)
	query := definition.Query(filter)
	promResp, err := s.queryRange(ctx, query, req.Start, req.End, req.Step)
	if err != nil {
		s.logger.WithError(err).WithFields(logrus.Fields{
			"service_alias": req.ServiceAlias,
			"metric_key":    req.MetricKey,
			"query":         query,
		}).Warn("Failed to query VM monitor range")
		return model.VMMonitorQueryRangeResponse{}, err
	}
	if len(promResp.Data.Result) == 0 && definition.FallbackQuery != nil {
		fallbackQuery := definition.FallbackQuery(filter)
		fallbackResp, fallbackErr := s.queryRange(ctx, fallbackQuery, req.Start, req.End, req.Step)
		if fallbackErr != nil {
			s.logger.WithError(fallbackErr).WithFields(logrus.Fields{
				"service_alias":  req.ServiceAlias,
				"metric_key":     req.MetricKey,
				"query":          query,
				"fallback_query": fallbackQuery,
			}).Warn("Failed to query fallback VM monitor range")
		} else if len(fallbackResp.Data.Result) > 0 {
			promResp = fallbackResp
		}
	}

	return model.VMMonitorQueryRangeResponse{
		MetricKey: req.MetricKey,
		Title:     definition.Title,
		Unit:      definition.Unit,
		Series:    normalizePrometheusSeries(req.MetricKey, promResp.Data.Result),
	}, nil
}

func buildVMServiceAliasFilter(serviceAlias string) string {
	return fmt.Sprintf(`kubernetes_vmi_label_service_alias=%q`, serviceAlias)
}

func buildFilesystemMetricFilter(baseFilter string) string {
	return fmt.Sprintf(`%s,mount_point=~".+",mount_point!="System Reserved",file_system_type!~"%s"`, baseFilter, excludedFilesystemTypesRegex)
}

func buildStorageMetricFilter(baseFilter string) string {
	return fmt.Sprintf(`%s,drive!~"%s"`, baseFilter, excludedStorageDrivesRegex)
}

func (s *VMMonitorService) queryRange(ctx context.Context, query string, start, end int64, step string) (prometheusQueryRangeResponse, error) {
	endpoint, err := url.Parse(s.prometheusURL + "/api/v1/query_range")
	if err != nil {
		return prometheusQueryRangeResponse{}, err
	}

	params := endpoint.Query()
	params.Set("query", query)
	params.Set("start", strconv.FormatInt(start, 10))
	params.Set("end", strconv.FormatInt(end, 10))
	params.Set("step", step)
	endpoint.RawQuery = params.Encode()

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), http.NoBody)
	if err != nil {
		return prometheusQueryRangeResponse{}, err
	}

	resp, err := s.httpClient.Do(httpReq)
	if err != nil {
		return prometheusQueryRangeResponse{}, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return prometheusQueryRangeResponse{}, fmt.Errorf("prometheus query_range returned status %d", resp.StatusCode)
	}

	var payload prometheusQueryRangeResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return prometheusQueryRangeResponse{}, err
	}
	if payload.Status != "success" {
		return prometheusQueryRangeResponse{}, fmt.Errorf("prometheus query_range failed with status %s", payload.Status)
	}
	return payload, nil
}

type prometheusQueryRangeResponse struct {
	Status string                   `json:"status"`
	Data   prometheusQueryRangeData `json:"data"`
}

type prometheusQueryRangeData struct {
	ResultType string                   `json:"resultType"`
	Result     []prometheusMatrixResult `json:"result"`
}

type prometheusMatrixResult struct {
	Metric map[string]string `json:"metric"`
	Values [][2]any          `json:"values"`
}

func normalizePrometheusSeries(metricKey string, results []prometheusMatrixResult) []model.VMMonitorSeries {
	if metricKey == "memory_used" {
		return normalizeMergedMemorySeries(results)
	}

	series := make([]model.VMMonitorSeries, 0, len(results))
	for _, result := range results {
		points := make([][2]float64, 0, len(result.Values))
		for _, pair := range result.Values {
			timestamp, ok := pair[0].(float64)
			if !ok {
				continue
			}

			valueString, ok := pair[1].(string)
			if !ok {
				continue
			}
			value, err := strconv.ParseFloat(valueString, 64)
			if err != nil {
				continue
			}
			points = append(points, [2]float64{timestamp, value})
		}

		name, ok := buildSeriesNameForMetric(metricKey, result.Metric)
		if !ok {
			continue
		}
		series = append(series, model.VMMonitorSeries{
			Name:   name,
			Points: points,
		})
	}
	return series
}

func normalizeMergedMemorySeries(results []prometheusMatrixResult) []model.VMMonitorSeries {
	type mergedSeries struct {
		name   string
		points [][2]float64
	}

	merged := make(map[string]*mergedSeries, len(results))
	order := make([]string, 0, len(results))

	for _, result := range results {
		points := make([][2]float64, 0, len(result.Values))
		for _, pair := range result.Values {
			timestamp, ok := pair[0].(float64)
			if !ok {
				continue
			}

			valueString, ok := pair[1].(string)
			if !ok {
				continue
			}
			value, err := strconv.ParseFloat(valueString, 64)
			if err != nil {
				continue
			}
			points = append(points, [2]float64{timestamp, value})
		}

		name, ok := buildSeriesNameForMetric("memory_used", result.Metric)
		if !ok {
			continue
		}

		key := buildMemorySeriesGroupKey(result.Metric, name)
		if _, exists := merged[key]; !exists {
			merged[key] = &mergedSeries{name: name}
			order = append(order, key)
		}
		merged[key].points = append(merged[key].points, points...)
	}

	series := make([]model.VMMonitorSeries, 0, len(order))
	for _, key := range order {
		item := merged[key]
		sortSeriesPoints(item.points)
		series = append(series, model.VMMonitorSeries{
			Name:   item.name,
			Points: dedupeSeriesPoints(item.points),
		})
	}
	return series
}

func buildMemorySeriesGroupKey(metric map[string]string, fallbackName string) string {
	namespace := strings.TrimSpace(metric["namespace"])
	name := strings.TrimSpace(metric["name"])
	if namespace != "" || name != "" {
		return namespace + "/" + name
	}
	return fallbackName
}

func sortSeriesPoints(points [][2]float64) {
	sort.SliceStable(points, func(i, j int) bool {
		return points[i][0] < points[j][0]
	})
}

func dedupeSeriesPoints(points [][2]float64) [][2]float64 {
	if len(points) < 2 {
		return points
	}

	result := make([][2]float64, 0, len(points))
	for _, point := range points {
		if len(result) > 0 && result[len(result)-1][0] == point[0] {
			result[len(result)-1] = point
			continue
		}
		result = append(result, point)
	}
	return result
}

func buildSeriesNameForMetric(metricKey string, metric map[string]string) (string, bool) {
	if metricKey == "filesystem_used_bytes" || metricKey == "filesystem_usage_percent" {
		return buildFilesystemSeriesName(metric)
	}
	return buildSeriesName(metric), true
}

func buildFilesystemSeriesName(metric map[string]string) (string, bool) {
	mountPoint := strings.TrimSpace(metric["mount_point"])
	if mountPoint == "" || strings.EqualFold(mountPoint, "System Reserved") {
		return "", false
	}
	if isExcludedFilesystemType(metric["file_system_type"]) {
		return "", false
	}
	if label, ok := formatWindowsDriveLabel(mountPoint); ok {
		return label, true
	}
	return mountPoint, true
}

func isExcludedFilesystemType(fileSystemType string) bool {
	switch normalized := strings.ToLower(strings.TrimSpace(fileSystemType)); normalized {
	case "cdfs", "udf", "iso9660", "squashfs", "cramfs", "tmpfs", "devtmpfs",
		"proc", "sysfs", "selinuxfs", "securityfs", "pstore", "debugfs", "tracefs",
		"configfs", "binfmt_misc", "bpf", "devpts", "mqueue", "nsfs", "rpc_pipefs",
		"ramfs", "rootfs", "overlay", "fusectl":
		return true
	default:
		return strings.HasPrefix(normalized, "cgroup") || strings.HasPrefix(normalized, "fuse.")
	}
}

func formatWindowsDriveLabel(mountPoint string) (string, bool) {
	trimmed := strings.TrimSpace(mountPoint)
	if len(trimmed) < 2 || trimmed[1] != ':' {
		return "", false
	}
	drive := trimmed[0]
	if !((drive >= 'a' && drive <= 'z') || (drive >= 'A' && drive <= 'Z')) {
		return "", false
	}
	if len(trimmed) > 3 {
		return "", false
	}
	if len(trimmed) == 3 && trimmed[2] != '\\' && trimmed[2] != '/' {
		return "", false
	}
	return strings.ToUpper(string(drive)) + "盘", true
}

func buildSeriesName(metric map[string]string) string {
	name := strings.TrimSpace(metric["name"])
	iface := strings.TrimSpace(metric["interface"])
	drive := strings.TrimSpace(metric["drive"])
	diskName := strings.TrimSpace(metric["disk_name"])
	mountPoint := strings.TrimSpace(metric["mount_point"])

	switch {
	case name != "" && iface != "":
		return fmt.Sprintf("%s / %s", name, iface)
	case name != "" && drive != "":
		return fmt.Sprintf("%s / %s", name, drive)
	case name != "" && diskName != "":
		return fmt.Sprintf("%s / %s", name, diskName)
	case name != "" && mountPoint != "":
		return fmt.Sprintf("%s / %s", name, mountPoint)
	case name != "":
		return name
	case iface != "":
		return iface
	case drive != "":
		return drive
	case diskName != "":
		return diskName
	case mountPoint != "":
		return mountPoint
	default:
		return "series"
	}
}
