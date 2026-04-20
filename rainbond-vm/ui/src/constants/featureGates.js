const featureGateCatalog = [
  {
    value: 'VMExport',
    titleZh: '虚拟机导出',
    descriptionZh: '支持导出虚拟机镜像、磁盘或清单。',
  },
  {
    value: 'Snapshot',
    titleZh: '虚拟机快照',
    descriptionZh: '支持创建和恢复虚拟机快照。',
  },
  {
    value: 'HostDevices',
    titleZh: '宿主机直通设备',
    descriptionZh: '允许把宿主机上的 PCI、USB 等设备直通给虚拟机。',
  },
  {
    value: 'ExpandDisks',
    titleZh: '磁盘扩容',
    descriptionZh: '允许扩容虚拟机磁盘容量。',
  },
  {
    value: 'CPUManager',
    titleZh: 'CPU 管理器',
    descriptionZh: '与 Kubernetes CPU Manager 协同，为虚拟机分配独占 CPU。',
  },
  {
    value: 'ExperimentalIgnitionSupport',
    titleZh: 'Ignition 初始化支持',
    descriptionZh: '为来宾系统注入 Ignition 初始化配置。',
  },
  {
    value: 'HypervStrictCheck',
    titleZh: 'Hyper-V 严格校验',
    descriptionZh: '对 Hyper-V 相关能力执行更严格的兼容性检查。',
  },
  {
    value: 'Sidecar',
    titleZh: 'Sidecar 辅助容器',
    descriptionZh: '允许在虚拟机工作负载旁边挂载 Sidecar 容器。',
  },
  {
    value: 'HotplugVolumes',
    titleZh: '热插拔卷',
    descriptionZh: '允许运行中的虚拟机热插拔数据卷。',
  },
  {
    value: 'HostDisk',
    titleZh: '宿主机磁盘',
    descriptionZh: '允许直接使用宿主机目录或磁盘作为卷。',
  },
  {
    value: 'UtilityVolumes',
    titleZh: '工具卷',
    descriptionZh: '允许将运维用途的辅助卷挂载到虚拟机相关 Pod。',
  },
  {
    value: 'DownwardMetrics',
    titleZh: '下行指标卷',
    descriptionZh: '将运行指标以下行卷形式暴露给来宾系统。',
  },
  {
    value: 'Root',
    titleZh: 'Root 运行模式',
    descriptionZh: '允许相关组件以 root 权限运行。',
  },
  {
    value: 'WorkloadEncryptionSEV',
    titleZh: 'SEV 工作负载加密',
    descriptionZh: '在 AMD SEV 环境下启用来宾内存加密。',
  },
  {
    value: 'WorkloadEncryptionTDX',
    titleZh: 'TDX 工作负载加密',
    descriptionZh: '在 Intel TDX 环境下启用机密计算能力。',
  },
  {
    value: 'VSOCK',
    titleZh: 'Virtio VSOCK',
    descriptionZh: '启用宿主机与来宾之间的 VSOCK 通道。',
  },
  {
    value: 'KubevirtSeccompProfile',
    titleZh: 'KubeVirt Seccomp 配置',
    descriptionZh: '安装并允许使用 KubeVirt 自定义 seccomp profile。',
  },
  {
    value: 'PersistentReservation',
    titleZh: '持久化预留',
    descriptionZh: '支持 SCSI Persistent Reservation 能力。',
  },
  {
    value: 'AlignCPUs',
    titleZh: 'CPU 对齐',
    descriptionZh: '为模拟器线程补齐 CPU 分配，保持配额对齐。',
  },
  {
    value: 'NodeRestriction',
    titleZh: '节点限制',
    descriptionZh: '为 virt-handler 启用类似 kubelet 的节点限制能力。',
  },
  {
    value: 'ImageVolume',
    titleZh: '镜像卷',
    descriptionZh: '使用 Kubernetes ImageVolume 减少 containerDisk 辅助容器。',
  },
  {
    value: 'LibvirtHooksServerAndClient',
    titleZh: 'Libvirt Hook 服务端/客户端',
    descriptionZh: '允许迁移目标端执行 libvirt 预迁移 hooks。',
  },
  {
    value: 'IncrementalBackup',
    titleZh: '增量备份',
    descriptionZh: '支持虚拟机的全量和增量备份能力。',
  },
  {
    value: 'EnableVirtioFsStorageVolumes',
    titleZh: 'VirtioFS 存储卷',
    descriptionZh: '允许通过 virtiofs 挂载存储卷。',
  },
  {
    value: 'GPUsWithDRA',
    titleZh: 'DRA GPU 设备',
    descriptionZh: '允许虚拟机使用由 DRA 分配的 GPU 资源。',
  },
  {
    value: 'HostDevicesWithDRA',
    titleZh: 'DRA 宿主机设备',
    descriptionZh: '允许虚拟机使用由 DRA 分配的宿主机设备资源。',
  },
  {
    value: 'PCINUMAAwareTopology',
    titleZh: 'PCI NUMA 感知拓扑',
    descriptionZh: '为直通 PCI 设备启用 NUMA 感知拓扑。',
  },
  {
    value: 'DecentralizedLiveMigration',
    titleZh: '去中心化热迁移',
    descriptionZh: '让热迁移流程更多在源端和目标端协同完成。',
  },
  {
    value: 'ObjectGraph',
    titleZh: '对象关系图',
    descriptionZh: '提供虚拟机与相关 Kubernetes 对象的关联视图。',
  },
  {
    value: 'DeclarativeHotplugVolumes',
    titleZh: '声明式热插拔卷',
    descriptionZh: '以声明式方式增删卷并处理光驱介质的装载与弹出。',
  },
  {
    value: 'SecureExecution',
    titleZh: 'IBM Z 安全执行',
    descriptionZh: '在 IBM Z 架构上启用安全执行虚拟机能力。',
  },
  {
    value: 'VideoConfig',
    titleZh: '显示设备配置',
    descriptionZh: '允许显式配置 VGA、Bochs、Virtio 等视频设备。',
  },
  {
    value: 'PanicDevices',
    titleZh: 'Panic 设备',
    descriptionZh: '允许为来宾添加 panic 设备以便上报崩溃信号。',
  },
  {
    value: 'PasstBinding',
    titleZh: 'Passt 网络绑定',
    descriptionZh: '启用 passt core 网络绑定能力。',
  },
  {
    value: 'MigrationPriorityQueue',
    titleZh: '迁移优先级队列',
    descriptionZh: '让系统迁移优先于用户主动发起的迁移。',
  },
  {
    value: 'ConfigurableHypervisor',
    titleZh: '可配置 Hypervisor',
    descriptionZh: '允许使用 KVM 之外的 Hypervisor 后端。',
  },
  {
    value: 'PodSecondaryInterfaceNamingUpgrade',
    titleZh: 'Pod 次网卡命名升级',
    descriptionZh: '修复旧版 Pod 次网卡序号命名方案。',
  },
  {
    value: 'ExternalNetResourceInjection',
    titleZh: '外部网络资源注入',
    descriptionZh: '控制 NAD 查询与相关 RBAC 自动注入逻辑。',
  },
  {
    value: 'RebootPolicy',
    titleZh: '重启策略',
    descriptionZh: '允许设置来宾重启后的 VMI 处理策略。',
  },
  {
    value: 'Template',
    titleZh: '模板组件',
    descriptionZh: '允许 virt-operator 部署 virt-template 组件。',
  },
  {
    value: 'VmiMemoryOverheadReport',
    titleZh: '内存开销报告',
    descriptionZh: '在 VMI 状态中上报虚拟机内存开销。',
  },
  {
    value: 'ContainerPathVolumes',
    titleZh: '容器路径卷',
    descriptionZh: '通过 virtiofs 将 Pod 中的挂载路径暴露给虚拟机。',
  },
  {
    value: 'OptOutRoleAggregation',
    titleZh: '角色聚合可退出',
    descriptionZh: '允许关闭将 KubeVirt ClusterRole 聚合到默认 Kubernetes 角色。',
  },
  {
    value: 'LiveUpdateNADRef',
    titleZh: '动态更新 NAD 引用',
    descriptionZh: '允许运行中的虚拟机更新次网络 NAD 引用。',
  },
  {
    value: 'ReservedOverheadMemlock',
    titleZh: '预留开销与内存锁定',
    descriptionZh: '允许预留额外内存开销并配置 memlock。',
  },
  {
    value: 'LiveMigration',
    titleZh: '热迁移',
    descriptionZh: '启用虚拟机热迁移能力。',
  },
  {
    value: 'SRIOVLiveMigration',
    titleZh: 'SR-IOV 热迁移',
    descriptionZh: '为 SR-IOV 场景启用热迁移支持。',
  },
  {
    value: 'NonRoot',
    titleZh: '非 Root 运行',
    descriptionZh: '允许相关组件以非 root 方式运行。',
  },
  {
    value: 'PSA',
    titleZh: 'Pod 安全准入',
    descriptionZh: '适配 Kubernetes Pod Security Admission。',
  },
  {
    value: 'CPUNodeDiscovery',
    titleZh: 'CPU 节点发现',
    descriptionZh: '发现节点 CPU 能力并提供给调度使用。',
  },
  {
    value: 'NUMA',
    titleZh: 'NUMA',
    descriptionZh: '启用 NUMA 拓扑相关能力。',
  },
  {
    value: 'GPU',
    titleZh: 'GPU',
    descriptionZh: '启用 GPU 设备透传或分配支持。',
  },
  {
    value: 'VMLiveUpdateFeatures',
    titleZh: '虚拟机在线更新',
    descriptionZh: '允许在线更新部分虚拟机配置，例如 CPU sockets。',
  },
  {
    value: 'CommonInstancetypesDeploymentGate',
    titleZh: '通用实例类型部署',
    descriptionZh: '部署 common-instancetypes 相关资源。',
  },
  {
    value: 'HotplugNICs',
    titleZh: '网卡热插拔',
    descriptionZh: '允许运行中的虚拟机热插拔网络接口。',
  },
  {
    value: 'BochsDisplayForEFIGuests',
    titleZh: 'EFI 使用 Bochs 显示',
    descriptionZh: '让 EFI 来宾默认使用 Bochs 显示而非 VGA。',
  },
  {
    value: 'AutoResourceLimitsGate',
    titleZh: '自动资源限制',
    descriptionZh: '根据命名空间资源配额自动设置虚拟机 limits。',
  },
  {
    value: 'DockerSELinuxMCSWorkaround',
    titleZh: 'Docker SELinux MCS 兼容',
    descriptionZh: '调整非计算容器的 SELinux 级别以兼容 Docker。',
  },
  {
    value: 'NetworkBindingPlugins',
    titleZh: '网络绑定插件',
    descriptionZh: '允许通过插件完成 Pod 与虚拟机网络绑定。',
  },
  {
    value: 'DynamicPodInterfaceNaming',
    titleZh: '动态 Pod 网卡命名',
    descriptionZh: '动态识别主网卡并调整命名方式。',
  },
  {
    value: 'Passt',
    titleZh: 'Passt 网络模式',
    descriptionZh: '启用旧版 passt 网络能力。',
  },
  {
    value: 'Macvtap',
    titleZh: 'Macvtap 网络模式',
    descriptionZh: '启用 macvtap 网络能力。',
  },
  {
    value: 'PasstIPStackMigration',
    titleZh: 'Passt IP 栈迁移',
    descriptionZh: '处理 passt 网络栈迁移相关兼容能力。',
  },
  {
    value: 'ExperimentalVirtiofsSupport',
    titleZh: '实验性 VirtioFS',
    descriptionZh: '启用旧版实验性 virtiofs 支持。',
  },
  {
    value: 'VolumesUpdateStrategy',
    titleZh: '卷更新策略',
    descriptionZh: '允许配置卷更新策略。',
  },
  {
    value: 'VolumeMigration',
    titleZh: '存储迁移',
    descriptionZh: '允许卷在更新策略配合下执行迁移。',
  },
  {
    value: 'DisableCustomSELinuxPolicy',
    titleZh: '禁用自定义 SELinux 策略',
    descriptionZh: '不再为 virt-launcher 安装自定义 SELinux 策略。',
  },
  {
    value: 'ClusterProfiler',
    titleZh: '集群性能剖析',
    descriptionZh: '启用集群级性能分析能力。',
  },
  {
    value: 'VMPersistentState',
    titleZh: '虚拟机持久状态',
    descriptionZh: '持久化 vTPM 等虚拟机后端状态文件。',
  },
  {
    value: 'InstancetypeReferencePolicy',
    titleZh: '实例类型引用策略',
    descriptionZh: '控制虚拟机引用实例类型与偏好的策略。',
  },
  {
    value: 'MultiArchitecture',
    titleZh: '多架构',
    descriptionZh: '允许虚拟机请求并调度到目标架构节点。',
  },
  {
    value: 'EnableVirtioFsConfigVolumes',
    titleZh: 'VirtioFS 配置卷',
    descriptionZh: '允许通过 virtiofs 挂载 ConfigMap、Secret 等配置卷。',
  },
  {
    value: 'DisableMDEVConfiguration',
    titleZh: '禁用 MDEV 配置',
    descriptionZh: '关闭 mediated devices 的创建与删除处理。',
  },
]

const defaultFeatureGates = ['VMExport', 'Snapshot', 'HostDevices']

const featureGateMap = featureGateCatalog.reduce((result, item) => {
  result[item.value] = item
  return result
}, {})

function isDefaultFeatureGate(value) {
  return defaultFeatureGates.includes(value)
}

function mergeRequiredFeatureGates(values = []) {
  const normalizedValues = Array.isArray(values)
    ? values
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean)
    : []
  const uniqueValues = Array.from(new Set(normalizedValues))
  const optionalValues = uniqueValues.filter(value => !isDefaultFeatureGate(value))

  return [...defaultFeatureGates, ...optionalValues]
}

function getFeatureGateMeta(value) {
  const normalizedValue = typeof value === 'string' ? value.trim() : ''
  if (!normalizedValue) {
    return {
      value: '',
      titleZh: '自定义开关',
      descriptionZh: '这个开关不在当前内置清单中，将按原值保存。',
    }
  }

  return (
    featureGateMap[normalizedValue] || {
      value: normalizedValue,
      titleZh: '自定义开关',
      descriptionZh: '这个开关不在当前内置清单中，将按原值保存。',
    }
  )
}

function buildFeatureGateOptions() {
  return [...featureGateCatalog]
    .sort((left, right) => {
      if (isDefaultFeatureGate(left.value) && !isDefaultFeatureGate(right.value)) {
        return -1
      }
      if (!isDefaultFeatureGate(left.value) && isDefaultFeatureGate(right.value)) {
        return 1
      }
      return left.value.localeCompare(right.value)
    })
    .map(item => ({
      ...item,
      isDefault: isDefaultFeatureGate(item.value),
      label: `${item.titleZh}（${item.value}）`,
      searchText: `${item.value} ${item.titleZh} ${item.descriptionZh}`.toLowerCase(),
    }))
}

export {
  featureGateCatalog,
  defaultFeatureGates,
  mergeRequiredFeatureGates,
  isDefaultFeatureGate,
  getFeatureGateMeta,
  buildFeatureGateOptions,
}

export default {
  featureGateCatalog,
  defaultFeatureGates,
  mergeRequiredFeatureGates,
  isDefaultFeatureGate,
  getFeatureGateMeta,
  buildFeatureGateOptions,
}
