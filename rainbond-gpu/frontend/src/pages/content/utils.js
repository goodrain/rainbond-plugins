export const detectVendor = (model) => {
  if (!model) return 'Unknown'

  const modelLower = model.toLowerCase()
  const vendorMatchers = [
    ['NVIDIA', ['tesla', 'a100', 'h100', 'v100', 'rtx', 'gtx']],
    ['AMD', ['mi', 'radeon', 'instinct']],
    ['Huawei', ['ascend', '910']],
    ['Intel', ['ponte', 'intel', 'max']],
    ['Moore Threads', ['mtt', 's80', 's70']],
    ['Biren', ['br100', 'biren']],
    ['Hygon', ['dcu', 'hygon']],
    ['Iluvatar', ['bi-v', 'iluvatar']],
    ['Cambricon', ['mlu', 'cambricon']]
  ]

  const matchedVendor = vendorMatchers.find(([, keywords]) =>
    keywords.some((keyword) => modelLower.includes(keyword))
  )

  return matchedVendor ? matchedVendor[0] : 'Unknown'
}

export const mapNodeStatus = (status) => {
  const statusMap = {
    Ready: 'running',
    NotReady: 'error',
    Unknown: 'warning'
  }

  return statusMap[status] || 'warning'
}

export const getUsageColor = (percent) => {
  if (percent >= 80) return '#ff4d4f'
  if (percent >= 60) return '#faad14'
  return '#52c41a'
}

const toGigabytes = (memory) => Math.round((memory || 0) / 1024)

const toPreciseGigabytes = (memory) =>
  Math.round(((memory || 0) / 1024) * 10) / 10

const buildMetadataLookup = ({ teams = [], components = [] } = {}) => {
  const teamsByIdentity = new Map()
  teams.forEach((team) => {
    const identities = [
      team.tenant_id,
      team.team_id,
      team.tenant_name,
      team.team_name,
      team.namespace
    ]
    identities
      .filter(Boolean)
      .forEach((identity) => teamsByIdentity.set(identity, team))
  })

  const componentsByServiceId = new Map()
  components.forEach((component) => {
    if (component.service_id) {
      componentsByServiceId.set(component.service_id, component)
    }
  })

  return { teamsByIdentity, componentsByServiceId }
}

const mapAllocation = (
  allocation,
  nodeName,
  cardIndex,
  allocationIndex,
  metadataLookup
) => {
  const component = metadataLookup.componentsByServiceId.get(
    allocation.service_id
  )
  const team =
    metadataLookup.teamsByIdentity.get(allocation.tenant_id) ||
    metadataLookup.teamsByIdentity.get(component?.tenant_id) ||
    metadataLookup.teamsByIdentity.get(allocation.team_name) ||
    metadataLookup.teamsByIdentity.get(allocation.namespace)

  return {
    id: allocation.id || `${nodeName}-${cardIndex}-${allocationIndex}`,
    podName: allocation.pod_name || '-',
    source: allocation.source === 'yaml' ? 'yaml' : 'platform',
    tenantId: allocation.tenant_id || component?.tenant_id || '',
    appId: allocation.app_id || '',
    serviceId: allocation.service_id || '',
    teamName:
      team?.team_name || team?.tenant_name || allocation.team_name || '',
    teamAlias:
      team?.team_alias ||
      team?.tenant_alias ||
      allocation.team_alias ||
      allocation.team_name ||
      '',
    applicationName:
      component?.application_name || allocation.application_name || '',
    componentName: component?.service_cname || allocation.component_name || '',
    instanceName: allocation.instance_name || '',
    namespace: allocation.namespace || '',
    workloadKind: allocation.workload_kind || '',
    workloadName: allocation.workload_name || '',
    containerName: allocation.container_name || '',
    vgpuSlice: allocation.vgpu_slice || '',
    memoryAllocated: toPreciseGigabytes(allocation.memory_allocated),
    memoryUsed: toPreciseGigabytes(allocation.memory_used)
  }
}

const mapGpuCard = (card, nodeName, metadataLookup) => ({
  id: card.index,
  model: card.model,
  vendor: detectVendor(card.model),
  memory: toGigabytes(card.memory),
  memoryAllocated: toGigabytes(card.memory_allocated),
  memoryUsed: toGigabytes(card.memory_used),
  memoryFree: toGigabytes(card.memory_free),
  utilization: Math.round(card.utilization || 0),
  memoryUtilAllocated: Math.round(card.memory_util_allocated || 0),
  memoryUtilActual: Math.round(card.memory_util_actual || 0),
  temperature: card.temperature || 0,
  memoryTemperature: card.memory_temperature || 0,
  powerUsage: card.power_usage ? Math.round(card.power_usage * 10) / 10 : 0,
  powerLimit: card.power_limit || 0,
  tensorCoreActive: card.tensor_core_active
    ? Math.round(card.tensor_core_active * 100)
    : 0,
  xidErrors: card.xid_errors || 0,
  allocations: (card.allocations || []).map((allocation, allocationIndex) =>
    mapAllocation(
      allocation,
      nodeName,
      card.index,
      allocationIndex,
      metadataLookup
    )
  )
})

const mapNode = (node, index, metadataLookup) => ({
  id: index + 1,
  name: node.node_name,
  status: mapNodeStatus(node.node_status),
  totalGpus: node.total_gpus || 0,
  allocatedGpus: node.allocated_gpus || 0,
  totalMemory: toGigabytes(node.total_memory),
  allocatedMemory: toGigabytes(node.allocated_memory),
  usedMemory: toGigabytes(node.used_memory),
  freeMemory: toGigabytes(node.free_memory),
  averageUtil: Math.round(node.average_util || 0),
  gpuModel: node.gpu_model || '',
  gpuCards: (node.gpu_cards || []).map((card) =>
    mapGpuCard(card, node.node_name, metadataLookup)
  )
})

export const mapGpuOverview = (apiData, metadata = {}) => {
  const metadataLookup = buildMetadataLookup(metadata)

  return {
    gpuOverview: {
      totalNodes: apiData.total_nodes || 0,
      totalGPUs: apiData.total_gpus || 0,
      usedGPUs: apiData.allocated_gpus || 0,
      totalMemory: toGigabytes(apiData.total_memory),
      usedMemory: toGigabytes(apiData.allocated_memory),
      actualMemory: toGigabytes(apiData.used_memory),
      avgUtilization: Math.round(apiData.average_utilization || 0),
      memoryUtilization: Math.round(apiData.memory_utilization || 0)
    },
    nodes: (apiData.nodes || []).map((node, index) =>
      mapNode(node, index, metadataLookup)
    )
  }
}

const roundToOneDecimal = (value) => Math.round(value * 10) / 10

export const aggregateComponentGpuUsage = (nodes = []) => {
  const componentMap = new Map()

  nodes.forEach((node) => {
    node.gpuCards.forEach((card) => {
      card.allocations.forEach((allocation) => {
        const isExternal = allocation.source === 'yaml'
        const componentName = isExternal
          ? allocation.podName || allocation.workloadName || '-'
          : allocation.componentName || '-'
        const key = isExternal
          ? `yaml:${allocation.namespace}:${componentName}`
          : `platform:${allocation.teamName}:${allocation.applicationName}:${componentName}`
        const usage = componentMap.get(key) || {
          id: key,
          source: allocation.source,
          tenantId: allocation.tenantId || '',
          componentName,
          applicationName: isExternal ? '-' : allocation.applicationName || '-',
          teamName: allocation.teamName || '',
          teamAlias: isExternal
            ? allocation.namespace || '-'
            : allocation.teamAlias || '-',
          memoryAllocated: 0,
          memoryUsed: 0,
          gpuCards: new Set(),
          instances: new Set()
        }

        usage.memoryAllocated += allocation.memoryAllocated
        usage.memoryUsed += allocation.memoryUsed
        usage.gpuCards.add(`${node.name}:${card.id}`)
        usage.instances.add(allocation.podName || allocation.id)
        componentMap.set(key, usage)
      })
    })
  })

  return Array.from(componentMap.values())
    .map((usage) => ({
      ...usage,
      memoryAllocated: roundToOneDecimal(usage.memoryAllocated),
      memoryUsed: roundToOneDecimal(usage.memoryUsed),
      gpuCount: usage.gpuCards.size,
      instanceCount: usage.instances.size
    }))
    .sort((left, right) => right.memoryUsed - left.memoryUsed)
}
