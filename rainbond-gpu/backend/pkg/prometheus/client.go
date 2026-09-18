package prometheus

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// Client is a Prometheus API client
type Client struct {
	baseURL    string
	httpClient *http.Client
}

// NewClient creates a new Prometheus client
func NewClient(prometheusURL string) *Client {
	return &Client{
		baseURL: prometheusURL,
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

// QueryResult represents a Prometheus query result
type QueryResult struct {
	Status string `json:"status"`
	Data   struct {
		ResultType string   `json:"resultType"`
		Result     []Result `json:"result"`
	} `json:"data"`
}

// Result represents a single Prometheus metric result
type Result struct {
	Metric map[string]string `json:"metric"`
	Value  []interface{}     `json:"value"`
}

// Query executes a PromQL query
func (c *Client) Query(ctx context.Context, query string) (*QueryResult, error) {
	params := url.Values{}
	params.Add("query", query)

	url := fmt.Sprintf("%s/api/v1/query?%s", c.baseURL, params.Encode())

	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, fmt.Errorf("failed to create request: %w", err)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to execute query: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("prometheus returned status %d: %s", resp.StatusCode, string(body))
	}

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("failed to read response: %w", err)
	}

	var result QueryResult
	if err := json.Unmarshal(body, &result); err != nil {
		return nil, fmt.Errorf("failed to parse response: %w", err)
	}

	if result.Status != "success" {
		return nil, fmt.Errorf("query failed with status: %s", result.Status)
	}

	return &result, nil
}

// GPUDevice represents a physical GPU device from Prometheus metrics
type GPUDevice struct {
	DeviceIdx       string
	DeviceUUID      string
	NodeID          string
	DeviceType      string
	MemoryLimit     int64 // Memory limit in MiB
	MemoryAllocated int64 // Memory allocated in MiB
	CoreLimit       int64 // Core limit (0-100)
	CoreAllocated   int64 // Core allocated (0-100)
	SharedNum       int64 // Number of containers sharing this GPU
	Zone            string
}

// VGPUAllocation represents a HAMi vGPU memory allocation for one container.
type VGPUAllocation struct {
	ContainerIndex  int
	DeviceUUID      string
	Namespace       string
	NodeName        string
	PodName         string
	Zone            string
	MemoryAllocated int64 // MiB
}

// VGPUUsage represents the real-time GPU memory used by one container.
type VGPUUsage struct {
	ContainerName string
	DeviceUUID    string
	Namespace     string
	NodeName      string
	PodName       string
	VDeviceIndex  string
	Zone          string
	MemoryUsed    int64 // MiB
}

// GetPhysicalGPUs queries Prometheus for physical GPU devices using nodeGPUOverview metric
func (c *Client) GetPhysicalGPUs(ctx context.Context) (map[string][]GPUDevice, error) {
	// Query nodeGPUOverview metric which contains physical GPU information
	query := "nodeGPUOverview"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query nodeGPUOverview: %w", err)
	}

	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_node_gpu_overview")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_node_gpu_overview: %w", err)
		}
		return parseHAMiV29PhysicalGPUs(result), nil
	}

	return parseLegacyPhysicalGPUs(result), nil
}

// GetGPUDeviceMemoryLimit queries Prometheus for GPU device memory limits
// Returns memory limits in MiB
func (c *Client) GetGPUDeviceMemoryLimit(ctx context.Context) (map[string]int64, error) {
	query := "GPUDeviceMemoryLimit"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query GPUDeviceMemoryLimit: %w", err)
	}
	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_gpu_memory_limit_bytes")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_gpu_memory_limit_bytes: %w", err)
		}
		return parseDeviceIntMetric(result, "device_uuid", bytesToMiB), nil
	}

	return parseDeviceIntMetric(result, "deviceuuid", bytesToMiB), nil
}

// GetGPUDeviceMemoryAllocated queries Prometheus for GPU device memory allocated
// Returns allocated memory in MiB
func (c *Client) GetGPUDeviceMemoryAllocated(ctx context.Context) (map[string]int64, error) {
	query := "GPUDeviceMemoryAllocated"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query GPUDeviceMemoryAllocated: %w", err)
	}
	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_gpu_memory_allocated_bytes")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_gpu_memory_allocated_bytes: %w", err)
		}
		return parseDeviceIntMetric(result, "device_uuid", bytesToMiB), nil
	}

	return parseDeviceIntMetric(result, "deviceuuid", bytesToMiB), nil
}

// GetGPUDeviceMemoryUsed queries HAMi physical GPU framebuffer usage.
func (c *Client) GetGPUDeviceMemoryUsed(ctx context.Context) (map[string]int64, error) {
	result, err := c.Query(ctx, "hami_host_gpu_memory_used_bytes")
	if err != nil {
		return nil, fmt.Errorf("failed to query hami_host_gpu_memory_used_bytes: %w", err)
	}
	return parseDeviceIntMetric(result, "device_uuid", bytesToMiB), nil
}

// GetVGPUAllocations queries per-container HAMi vGPU memory allocations.
func (c *Client) GetVGPUAllocations(ctx context.Context) ([]VGPUAllocation, error) {
	result, err := c.Query(ctx, "hami_vgpu_memory_allocated_bytes")
	if err != nil {
		return nil, fmt.Errorf("failed to query hami_vgpu_memory_allocated_bytes: %w", err)
	}

	allocations := make([]VGPUAllocation, 0, len(result.Data.Result))
	for _, item := range result.Data.Result {
		containerIndex, _ := strconv.Atoi(item.Metric["container_index"])
		allocation := VGPUAllocation{
			ContainerIndex:  containerIndex,
			DeviceUUID:      item.Metric["device_uuid"],
			Namespace:       item.Metric["namespace"],
			NodeName:        item.Metric["node"],
			PodName:         item.Metric["pod"],
			Zone:            item.Metric["zone"],
			MemoryAllocated: bytesToMiB(parseResultValueInt64(item)),
		}
		if allocation.DeviceUUID == "" || allocation.Namespace == "" || allocation.PodName == "" {
			continue
		}
		allocations = append(allocations, allocation)
	}

	return allocations, nil
}

// GetVGPUUsage queries per-container real-time HAMi GPU memory usage.
func (c *Client) GetVGPUUsage(ctx context.Context) ([]VGPUUsage, error) {
	result, err := c.Query(ctx, "hami_vgpu_memory_used_bytes")
	if err != nil {
		return nil, fmt.Errorf("failed to query hami_vgpu_memory_used_bytes: %w", err)
	}

	usages := make([]VGPUUsage, 0, len(result.Data.Result))
	for _, item := range result.Data.Result {
		usage := VGPUUsage{
			ContainerName: item.Metric["container"],
			DeviceUUID:    item.Metric["device_uuid"],
			Namespace:     item.Metric["namespace"],
			NodeName:      item.Metric["node"],
			PodName:       item.Metric["pod"],
			VDeviceIndex:  item.Metric["vdevice_index"],
			Zone:          item.Metric["zone"],
			MemoryUsed:    bytesToMiB(parseResultValueInt64(item)),
		}
		if usage.DeviceUUID == "" || usage.Namespace == "" || usage.PodName == "" {
			continue
		}
		usages = append(usages, usage)
	}

	return usages, nil
}

// GetGPUDeviceCoreLimit queries Prometheus for GPU device core limits
func (c *Client) GetGPUDeviceCoreLimit(ctx context.Context) (map[string]int64, error) {
	query := "GPUDeviceCoreLimit"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query GPUDeviceCoreLimit: %w", err)
	}
	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_gpu_core_limit_ratio")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_gpu_core_limit_ratio: %w", err)
		}
		return parseDeviceIntMetric(result, "device_uuid", identityInt64), nil
	}

	return parseDeviceIntMetric(result, "deviceuuid", identityInt64), nil
}

// GetGPUDeviceCoreAllocated queries Prometheus for GPU device core allocated
func (c *Client) GetGPUDeviceCoreAllocated(ctx context.Context) (map[string]int64, error) {
	query := "GPUDeviceCoreAllocated"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query GPUDeviceCoreAllocated: %w", err)
	}
	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_gpu_core_allocated_ratio")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_gpu_core_allocated_ratio: %w", err)
		}
		return parseDeviceIntMetric(result, "device_uuid", identityInt64), nil
	}

	return parseDeviceIntMetric(result, "deviceuuid", identityInt64), nil
}

func parseLegacyPhysicalGPUs(result *QueryResult) map[string][]GPUDevice {
	devicesByNode := make(map[string][]GPUDevice)

	for _, r := range result.Data.Result {
		device := GPUDevice{
			DeviceIdx:  r.Metric["deviceidx"],
			DeviceUUID: r.Metric["deviceuuid"],
			NodeID:     r.Metric["nodeid"],
			DeviceType: r.Metric["devicetype"],
			Zone:       r.Metric["zone"],
		}

		device.CoreAllocated = parseMetricLabelInt64(r.Metric, "devicecores")
		device.MemoryLimit = parseMetricLabelInt64(r.Metric, "devicememorylimit")
		device.SharedNum = parseMetricLabelInt64(r.Metric, "sharedcontainers")
		device.MemoryAllocated = parseResultValueInt64(r) / (1024 * 1024)

		devicesByNode[device.NodeID] = append(devicesByNode[device.NodeID], device)
	}

	return devicesByNode
}

func parseHAMiV29PhysicalGPUs(result *QueryResult) map[string][]GPUDevice {
	devicesByNode := make(map[string][]GPUDevice)

	for _, r := range result.Data.Result {
		device := GPUDevice{
			DeviceIdx:       r.Metric["device_index"],
			DeviceUUID:      r.Metric["device_uuid"],
			NodeID:          r.Metric["node"],
			DeviceType:      r.Metric["device_type"],
			Zone:            r.Metric["zone"],
			CoreAllocated:   parseMetricLabelInt64(r.Metric, "device_cores"),
			MemoryLimit:     parseMetricLabelInt64(r.Metric, "device_memory_limit"),
			SharedNum:       parseMetricLabelInt64(r.Metric, "shared_containers"),
			MemoryAllocated: parseResultValueInt64(r) / (1024 * 1024),
		}

		devicesByNode[device.NodeID] = append(devicesByNode[device.NodeID], device)
	}

	return devicesByNode
}

func parseDeviceIntMetric(result *QueryResult, uuidLabel string, convert func(int64) int64) map[string]int64 {
	values := make(map[string]int64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric[uuidLabel]
		if deviceUUID == "" {
			continue
		}
		values[deviceUUID] = convert(parseResultValueInt64(r))
	}

	return values
}

func parseDeviceFloatMetric(result *QueryResult, uuidLabel string, convert func(float64) float64) map[string]float64 {
	values := make(map[string]float64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric[uuidLabel]
		if deviceUUID == "" {
			continue
		}
		values[deviceUUID] = convert(parseResultValueFloat64(r))
	}

	return values
}

func parseMetricLabelInt64(metric map[string]string, label string) int64 {
	value, ok := metric[label]
	if !ok {
		return 0
	}
	return parseNumericStringToInt64(value)
}

func parseResultValueInt64(result Result) int64 {
	if len(result.Value) < 2 {
		return 0
	}
	value, ok := result.Value[1].(string)
	if !ok {
		return 0
	}
	return parseNumericStringToInt64(value)
}

func parseResultValueFloat64(result Result) float64 {
	if len(result.Value) < 2 {
		return 0
	}
	value, ok := result.Value[1].(string)
	if !ok {
		return 0
	}
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return 0
	}
	return parsed
}

func parseNumericStringToInt64(value string) int64 {
	parsed, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return 0
	}
	return int64(math.Round(parsed))
}

func bytesToMiB(value int64) int64 {
	return value / (1024 * 1024)
}

func identityInt64(value int64) int64 {
	return value
}

func identityFloat64(value float64) float64 {
	return value
}

// DCGMMetrics represents real-time GPU utilization metrics from DCGM
type DCGMMetrics struct {
	// Utilization Metrics
	GPUUtilization     float64 // GPU compute utilization (0-100%)
	MemoryUtilization  float64 // Memory bandwidth utilization (0-100%)
	EncoderUtilization float64 // Video encoder utilization (0-100%)
	DecoderUtilization float64 // Video decoder utilization (0-100%)

	// Memory Metrics
	MemoryUsed int64 // Actual framebuffer memory used in MiB
	MemoryFree int64 // Actual framebuffer memory free in MiB

	// Temperature Metrics
	GPUTemperature    int64 // GPU temperature in Celsius
	MemoryTemperature int64 // Memory temperature in Celsius

	// Power Metrics
	PowerUsage       float64 // Current power draw in Watts
	TotalEnergyUsage int64   // Total energy consumption since boot in mJ

	// Clock Frequencies
	SMClockMHz  int64 // SM (Streaming Multiprocessor) clock frequency in MHz
	MemClockMHz int64 // Memory clock frequency in MHz

	// Advanced Profiling Metrics
	GraphicsEngineActive float64 // Graphics engine activity ratio (0-1)
	TensorCoreActive     float64 // Tensor core activity ratio (0-1)
	DRAMActive           float64 // DRAM activity ratio (0-1)

	// PCIe Metrics
	PCIeTxBytes int64 // PCIe transmit bytes
	PCIeRxBytes int64 // PCIe receive bytes
	PCIeRetries int64 // Total number of PCIe retries

	// Error Metrics
	XIDErrors int64 // Value of last XID error (0 = no error)
}

// GetDCGMGPUUtilization queries DCGM_FI_DEV_GPU_UTIL for real GPU compute utilization
// Returns map[deviceUUID]utilization (0-100%)
func (c *Client) GetDCGMGPUUtilization(ctx context.Context) (map[string]float64, error) {
	query := "DCGM_FI_DEV_GPU_UTIL"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query DCGM_FI_DEV_GPU_UTIL: %w", err)
	}
	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_host_gpu_utilization_ratio")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_host_gpu_utilization_ratio: %w", err)
		}
		return parseDeviceFloatMetric(result, "device_uuid", identityFloat64), nil
	}

	utilization := make(map[string]float64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if util, ok := r.Value[1].(string); ok {
				var utilPercent float64
				fmt.Sscanf(util, "%f", &utilPercent)
				utilization[deviceUUID] = utilPercent
			}
		}
	}

	return utilization, nil
}

// GetDCGMMemoryUtilization queries DCGM_FI_DEV_MEM_COPY_UTIL for memory bandwidth utilization
// Returns map[deviceUUID]utilization (0-100%)
func (c *Client) GetDCGMMemoryUtilization(ctx context.Context) (map[string]float64, error) {
	query := "DCGM_FI_DEV_MEM_COPY_UTIL"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query DCGM_FI_DEV_MEM_COPY_UTIL: %w", err)
	}

	utilization := make(map[string]float64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if util, ok := r.Value[1].(string); ok {
				var utilPercent float64
				fmt.Sscanf(util, "%f", &utilPercent)
				utilization[deviceUUID] = utilPercent
			}
		}
	}

	return utilization, nil
}

// GetDCGMFramebufferUsed queries DCGM_FI_DEV_FB_USED for actual framebuffer memory used
// Returns map[deviceUUID]memoryUsed in MiB
func (c *Client) GetDCGMFramebufferUsed(ctx context.Context) (map[string]int64, error) {
	query := "DCGM_FI_DEV_FB_USED"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query DCGM_FI_DEV_FB_USED: %w", err)
	}
	if len(result.Data.Result) == 0 {
		result, err = c.Query(ctx, "hami_host_gpu_memory_used_bytes")
		if err != nil {
			return nil, fmt.Errorf("failed to query hami_host_gpu_memory_used_bytes: %w", err)
		}
		return parseDeviceIntMetric(result, "device_uuid", bytesToMiB), nil
	}

	memoryUsed := make(map[string]int64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if mem, ok := r.Value[1].(string); ok {
				var memMiB int64
				fmt.Sscanf(mem, "%d", &memMiB)
				memoryUsed[deviceUUID] = memMiB
			}
		}
	}

	return memoryUsed, nil
}

// GetDCGMFramebufferFree queries DCGM_FI_DEV_FB_FREE for actual framebuffer memory free
// Returns map[deviceUUID]memoryFree in MiB
func (c *Client) GetDCGMFramebufferFree(ctx context.Context) (map[string]int64, error) {
	query := "DCGM_FI_DEV_FB_FREE"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query DCGM_FI_DEV_FB_FREE: %w", err)
	}

	memoryFree := make(map[string]int64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if mem, ok := r.Value[1].(string); ok {
				var memMiB int64
				fmt.Sscanf(mem, "%d", &memMiB)
				memoryFree[deviceUUID] = memMiB
			}
		}
	}

	return memoryFree, nil
}

// GetDCGMTemperature queries DCGM_FI_DEV_GPU_TEMP for GPU temperature
// Returns map[deviceUUID]temperature in Celsius
func (c *Client) GetDCGMTemperature(ctx context.Context) (map[string]int64, error) {
	query := "DCGM_FI_DEV_GPU_TEMP"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query DCGM_FI_DEV_GPU_TEMP: %w", err)
	}

	temperature := make(map[string]int64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if temp, ok := r.Value[1].(string); ok {
				var tempC int64
				fmt.Sscanf(temp, "%d", &tempC)
				temperature[deviceUUID] = tempC
			}
		}
	}

	return temperature, nil
}

// GetDCGMPowerUsage queries DCGM_FI_DEV_POWER_USAGE for GPU power draw
// Returns map[deviceUUID]power in Watts
func (c *Client) GetDCGMPowerUsage(ctx context.Context) (map[string]float64, error) {
	query := "DCGM_FI_DEV_POWER_USAGE"
	result, err := c.Query(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("failed to query DCGM_FI_DEV_POWER_USAGE: %w", err)
	}

	powerUsage := make(map[string]float64)

	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if power, ok := r.Value[1].(string); ok {
				var powerW float64
				fmt.Sscanf(power, "%f", &powerW)
				powerUsage[deviceUUID] = powerW
			}
		}
	}

	return powerUsage, nil
}

// GetDCGMEncoderUtilization queries DCGM_FI_DEV_ENC_UTIL
func (c *Client) GetDCGMEncoderUtilization(ctx context.Context) (map[string]float64, error) {
	return c.queryDCGMFloatMetric(ctx, "DCGM_FI_DEV_ENC_UTIL")
}

// GetDCGMDecoderUtilization queries DCGM_FI_DEV_DEC_UTIL
func (c *Client) GetDCGMDecoderUtilization(ctx context.Context) (map[string]float64, error) {
	return c.queryDCGMFloatMetric(ctx, "DCGM_FI_DEV_DEC_UTIL")
}

// GetDCGMMemoryTemperature queries DCGM_FI_DEV_MEMORY_TEMP
func (c *Client) GetDCGMMemoryTemperature(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_DEV_MEMORY_TEMP")
}

// GetDCGMSMClock queries DCGM_FI_DEV_SM_CLOCK
func (c *Client) GetDCGMSMClock(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_DEV_SM_CLOCK")
}

// GetDCGMMemoryClock queries DCGM_FI_DEV_MEM_CLOCK
func (c *Client) GetDCGMMemoryClock(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_DEV_MEM_CLOCK")
}

// GetDCGMTotalEnergy queries DCGM_FI_DEV_TOTAL_ENERGY_CONSUMPTION
func (c *Client) GetDCGMTotalEnergy(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_DEV_TOTAL_ENERGY_CONSUMPTION")
}

// GetDCGMGraphicsEngineActive queries DCGM_FI_PROF_GR_ENGINE_ACTIVE
func (c *Client) GetDCGMGraphicsEngineActive(ctx context.Context) (map[string]float64, error) {
	return c.queryDCGMFloatMetric(ctx, "DCGM_FI_PROF_GR_ENGINE_ACTIVE")
}

// GetDCGMTensorCoreActive queries DCGM_FI_PROF_PIPE_TENSOR_ACTIVE
func (c *Client) GetDCGMTensorCoreActive(ctx context.Context) (map[string]float64, error) {
	return c.queryDCGMFloatMetric(ctx, "DCGM_FI_PROF_PIPE_TENSOR_ACTIVE")
}

// GetDCGMDRAMActive queries DCGM_FI_PROF_DRAM_ACTIVE
func (c *Client) GetDCGMDRAMActive(ctx context.Context) (map[string]float64, error) {
	return c.queryDCGMFloatMetric(ctx, "DCGM_FI_PROF_DRAM_ACTIVE")
}

// GetDCGMPCIeTxBytes queries DCGM_FI_PROF_PCIE_TX_BYTES
func (c *Client) GetDCGMPCIeTxBytes(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_PROF_PCIE_TX_BYTES")
}

// GetDCGMPCIeRxBytes queries DCGM_FI_PROF_PCIE_RX_BYTES
func (c *Client) GetDCGMPCIeRxBytes(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_PROF_PCIE_RX_BYTES")
}

// GetDCGMPCIeRetries queries DCGM_FI_DEV_PCIE_REPLAY_COUNTER
func (c *Client) GetDCGMPCIeRetries(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_DEV_PCIE_REPLAY_COUNTER")
}

// GetDCGMXIDErrors queries DCGM_FI_DEV_XID_ERRORS
func (c *Client) GetDCGMXIDErrors(ctx context.Context) (map[string]int64, error) {
	return c.queryDCGMIntMetric(ctx, "DCGM_FI_DEV_XID_ERRORS")
}

// Helper functions for querying DCGM metrics
func (c *Client) queryDCGMFloatMetric(ctx context.Context, metricName string) (map[string]float64, error) {
	result, err := c.Query(ctx, metricName)
	if err != nil {
		return nil, fmt.Errorf("failed to query %s: %w", metricName, err)
	}

	metrics := make(map[string]float64)
	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if val, ok := r.Value[1].(string); ok {
				var floatVal float64
				fmt.Sscanf(val, "%f", &floatVal)
				metrics[deviceUUID] = floatVal
			}
		}
	}
	return metrics, nil
}

func (c *Client) queryDCGMIntMetric(ctx context.Context, metricName string) (map[string]int64, error) {
	result, err := c.Query(ctx, metricName)
	if err != nil {
		return nil, fmt.Errorf("failed to query %s: %w", metricName, err)
	}

	metrics := make(map[string]int64)
	for _, r := range result.Data.Result {
		deviceUUID := r.Metric["UUID"]
		if len(r.Value) >= 2 {
			if val, ok := r.Value[1].(string); ok {
				var intVal int64
				fmt.Sscanf(val, "%d", &intVal)
				metrics[deviceUUID] = intVal
			}
		}
	}
	return metrics, nil
}

// GetDCGMMetrics queries all DCGM metrics for a comprehensive view
// Returns map[deviceUUID]DCGMMetrics
func (c *Client) GetDCGMMetrics(ctx context.Context) (map[string]DCGMMetrics, error) {
	// Query all metrics
	gpuUtil, _ := c.GetDCGMGPUUtilization(ctx)
	memUtil, _ := c.GetDCGMMemoryUtilization(ctx)
	encUtil, _ := c.GetDCGMEncoderUtilization(ctx)
	decUtil, _ := c.GetDCGMDecoderUtilization(ctx)

	memUsed, _ := c.GetDCGMFramebufferUsed(ctx)
	memFree, _ := c.GetDCGMFramebufferFree(ctx)

	gpuTemp, _ := c.GetDCGMTemperature(ctx)
	memTemp, _ := c.GetDCGMMemoryTemperature(ctx)

	power, _ := c.GetDCGMPowerUsage(ctx)
	energy, _ := c.GetDCGMTotalEnergy(ctx)

	smClock, _ := c.GetDCGMSMClock(ctx)
	memClock, _ := c.GetDCGMMemoryClock(ctx)

	grEngine, _ := c.GetDCGMGraphicsEngineActive(ctx)
	tensorCore, _ := c.GetDCGMTensorCoreActive(ctx)
	dramActive, _ := c.GetDCGMDRAMActive(ctx)

	pcieTx, _ := c.GetDCGMPCIeTxBytes(ctx)
	pcieRx, _ := c.GetDCGMPCIeRxBytes(ctx)
	pcieRetries, _ := c.GetDCGMPCIeRetries(ctx)

	xidErrors, _ := c.GetDCGMXIDErrors(ctx)

	// Combine all metrics by device UUID
	metrics := make(map[string]DCGMMetrics)

	// Collect all unique UUIDs
	allUUIDs := make(map[string]bool)
	for uuid := range gpuUtil {
		allUUIDs[uuid] = true
	}
	for uuid := range memUsed {
		allUUIDs[uuid] = true
	}

	// Build metrics for each device
	for uuid := range allUUIDs {
		metrics[uuid] = DCGMMetrics{
			// Utilization
			GPUUtilization:     gpuUtil[uuid],
			MemoryUtilization:  memUtil[uuid],
			EncoderUtilization: encUtil[uuid],
			DecoderUtilization: decUtil[uuid],

			// Memory
			MemoryUsed: memUsed[uuid],
			MemoryFree: memFree[uuid],

			// Temperature
			GPUTemperature:    gpuTemp[uuid],
			MemoryTemperature: memTemp[uuid],

			// Power
			PowerUsage:       power[uuid],
			TotalEnergyUsage: energy[uuid],

			// Clocks
			SMClockMHz:  smClock[uuid],
			MemClockMHz: memClock[uuid],

			// Profiling
			GraphicsEngineActive: grEngine[uuid],
			TensorCoreActive:     tensorCore[uuid],
			DRAMActive:           dramActive[uuid],

			// PCIe
			PCIeTxBytes: pcieTx[uuid],
			PCIeRxBytes: pcieRx[uuid],
			PCIeRetries: pcieRetries[uuid],

			// Errors
			XIDErrors: xidErrors[uuid],
		}
	}

	return metrics, nil
}
