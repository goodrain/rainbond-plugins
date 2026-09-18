package gpu

const (
	AllocationSourcePlatform = "platform"
	AllocationSourceYAML     = "yaml"
)

// GPUAllocation represents one Pod/container allocation on a physical GPU.
type GPUAllocation struct {
	ID              string `json:"id"`
	Source          string `json:"source"`
	TenantID        string `json:"tenant_id,omitempty"`
	AppID           string `json:"app_id,omitempty"`
	ServiceID       string `json:"service_id,omitempty"`
	TeamName        string `json:"team_name,omitempty"`
	TeamAlias       string `json:"team_alias,omitempty"`
	ApplicationName string `json:"application_name,omitempty"`
	ComponentName   string `json:"component_name,omitempty"`
	InstanceName    string `json:"instance_name,omitempty"`
	PodName         string `json:"pod_name"`
	Namespace       string `json:"namespace"`
	WorkloadKind    string `json:"workload_kind,omitempty"`
	WorkloadName    string `json:"workload_name,omitempty"`
	ContainerName   string `json:"container_name,omitempty"`
	VGPUSlice       string `json:"vgpu_slice,omitempty"`
	MemoryAllocated int64  `json:"memory_allocated"` // MiB
	MemoryUsed      int64  `json:"memory_used"`      // MiB
}

// GPUCard 表示单个 GPU 卡的信息
type GPUCard struct {
	Index int    `json:"index"`          // GPU 索引 (0, 1, 2...)
	Model string `json:"model"`          // GPU 型号（如 "NVIDIA-Tesla T4"）
	UUID  string `json:"uuid,omitempty"` // GPU 唯一标识符

	// 显存指标
	Memory              int64   `json:"memory"`                // GPU 总显存（单位：MiB）
	MemoryAllocated     int64   `json:"memory_allocated"`      // Pod 申请的显存配额（单位：MiB，来自 HAMi 分配指标）
	MemoryUsed          int64   `json:"memory_used"`           // 实际使用的显存（单位：MiB，来自 HAMi 实时指标）
	MemoryFree          int64   `json:"memory_free"`           // 空闲显存（单位：MiB）
	MemoryUtilAllocated float64 `json:"memory_util_allocated"` // 显存分配率（百分比 0-100）
	MemoryUtilActual    float64 `json:"memory_util_actual"`    // 显存实际使用率（百分比 0-100，来自 DCGM）

	// 利用率指标（来自 DCGM 硬件监控）
	Utilization         float64 `json:"utilization"`           // GPU 计算核心利用率（百分比 0-100）
	MemoryBandwidthUtil float64 `json:"memory_bandwidth_util"` // 显存带宽利用率（百分比 0-100）
	EncoderUtilization  float64 `json:"encoder_util"`          // 视频编码器利用率（百分比 0-100）
	DecoderUtilization  float64 `json:"decoder_util"`          // 视频解码器利用率（百分比 0-100）

	// 温度指标（来自 DCGM）
	Temperature       int `json:"temperature,omitempty"`        // GPU 核心温度（单位：摄氏度）
	MemoryTemperature int `json:"memory_temperature,omitempty"` // 显存温度（单位：摄氏度）

	// 功耗指标（来自 DCGM）
	PowerUsage  float64 `json:"power_usage,omitempty"`  // 当前功耗（单位：瓦特）
	TotalEnergy int64   `json:"total_energy,omitempty"` // 启动以来的总能耗（单位：毫焦耳）
	PowerLimit  int     `json:"power_limit,omitempty"`  // 功耗限制（单位：瓦特）

	// 时钟频率（来自 DCGM）
	SMClockMHz  int64 `json:"sm_clock_mhz,omitempty"`  // SM（流式多处理器）时钟频率（单位：MHz）
	MemClockMHz int64 `json:"mem_clock_mhz,omitempty"` // 显存时钟频率（单位：MHz）

	// 高级性能分析指标（来自 DCGM Profiling）
	GraphicsEngineActive float64 `json:"graphics_engine_active"` // 图形引擎活跃率（0-1，用于图形渲染任务）
	TensorCoreActive     float64 `json:"tensor_core_active"`     // Tensor Core 活跃率（0-1，用于识别 AI/深度学习任务）
	DRAMActive           float64 `json:"dram_active"`            // DRAM 接口活跃率（0-1）

	// PCIe 指标（来自 DCGM）
	PCIeTxBytes int64 `json:"pcie_tx_bytes"` // PCIe 发送字节数（累计）
	PCIeRxBytes int64 `json:"pcie_rx_bytes"` // PCIe 接收字节数（累计）
	PCIeRetries int64 `json:"pcie_retries"`  // PCIe 重试次数（累计，用于判断连接稳定性）

	// 健康/错误指标（来自 DCGM）
	XIDErrors int64 `json:"xid_errors"` // XID 错误代码（0 = 无错误，其他值表示硬件错误）

	Allocations []GPUAllocation `json:"allocations"`
}

// GPUNodeInfo 表示单个节点的 GPU 信息
type GPUNodeInfo struct {
	NodeName        string            `json:"node_name"`             // 节点名称/IP 地址
	NodeStatus      string            `json:"node_status"`           // 节点状态（Ready = 正常，NotReady = 异常）
	TotalGPUs       int               `json:"total_gpus"`            // 节点上的物理 GPU 卡数量
	AllocatableGPUs int               `json:"allocatable_gpus"`      // 可分配的 GPU 数量
	AllocatedGPUs   int               `json:"allocated_gpus"`        // 已分配的 GPU 数量（有多少 GPU 被 Pod 占用）
	GPUModel        string            `json:"gpu_model"`             // GPU 型号（如 "NVIDIA-Tesla T4"）
	TotalMemory     int64             `json:"total_memory"`          // 节点 GPU 总显存（单位：MiB）
	AllocatedMemory int64             `json:"allocated_memory"`      // 已分配的显存（单位：MiB，来自 Pod 资源请求）
	UsedMemory      int64             `json:"used_memory"`           // 实际使用的显存（单位：MiB，来自 DCGM 硬件数据）
	FreeMemory      int64             `json:"free_memory"`           // 空闲显存（单位：MiB）
	AverageUtil     float64           `json:"average_util"`          // 节点平均 GPU 利用率（百分比 0-100）
	GPUCards        []GPUCard         `json:"gpu_cards"`             // GPU 卡详细信息列表
	Labels          map[string]string `json:"labels,omitempty"`      // 节点标签（Kubernetes Labels）
	Annotations     map[string]string `json:"annotations,omitempty"` // 节点注解（Kubernetes Annotations）
}

// GPUOverview 表示集群级别的 GPU 总览
type GPUOverview struct {
	TotalNodes         int           `json:"total_nodes"`         // 集群中 GPU 节点总数
	TotalGPUs          int           `json:"total_gpus"`          // 集群中物理 GPU 卡总数
	AllocatedGPUs      int           `json:"allocated_gpus"`      // 已被分配的 GPU 卡数量
	FreeGPUs           int           `json:"free_gpus"`           // 空闲的 GPU 卡数量
	SchedulableVGPUs   int           `json:"schedulable_vgpus"`   // 可调度的 vGPU 数量
	AllocatedVGPUs     int           `json:"allocated_vgpus"`     // 已分配的 vGPU 数量
	TotalMemory        int64         `json:"total_memory"`        // 集群 GPU 总显存（单位：MiB）
	AllocatedMemory    int64         `json:"allocated_memory"`    // 已分配的显存（单位：MiB，来自 Pod 资源请求）
	UsedMemory         int64         `json:"used_memory"`         // 实际使用的显存（单位：MiB，来自 DCGM 硬件数据）
	FreeMemory         int64         `json:"free_memory"`         // 空闲显存（单位：MiB）
	AverageUtilization float64       `json:"average_utilization"` // 集群平均 GPU 利用率（百分比 0-100，来自 DCGM 真实数据）
	MemoryUtilization  float64       `json:"memory_utilization"`  // 显存分配率（百分比 0-100）= (allocated_memory / total_memory) × 100
	Nodes              []GPUNodeInfo `json:"nodes"`               // 节点列表，包含每个 GPU 节点的详细信息
}

// PodGPUUsage 表示 Pod 的 GPU 使用情况
type PodGPUUsage struct {
	PodName      string `json:"pod_name"`      // Pod 名称
	PodNamespace string `json:"pod_namespace"` // Pod 所属命名空间
	NodeName     string `json:"node_name"`     // Pod 所在节点名称
	GPUMemory    int64  `json:"gpu_memory"`    // Pod 使用的 GPU 显存（单位：MiB）
	GPUCores     int64  `json:"gpu_cores"`     // GPU 核心占用百分比（0-100）
}
