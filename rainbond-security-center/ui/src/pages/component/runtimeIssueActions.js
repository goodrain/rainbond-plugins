const firstText = values => {
  const source = Array.isArray(values) ? values : []
  for (let index = 0; index < source.length; index += 1) {
    const value = source[index]
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim()
    }
  }
  return ''
}

const issueSearchText = issue => {
  const source = issue || {}
  return [
    source.name,
    source.title,
    source.description,
    source.action,
    source.suggestion
  ].map(item => String(item || '').toLowerCase()).join(' ')
}

const matchesAny = (text, keywords) => keywords.some(keyword => text.indexOf(keyword) >= 0)

const runtimeConfigTarget = { kind: 'runtimeConfig', label: '运行安全配置' }

const runtimeConfigKeywords = [
  'securitycontext',
  'security context',
  'readonlyrootfilesystem',
  'read-only root',
  'read only root',
  'allowprivilegeescalation',
  'privilege escalation',
  'elevate its own privileges',
  'privileged',
  'runasnonroot',
  'runs as root',
  'root user',
  'runasuser',
  'runasgroup',
  'runs with uid',
  'runs with gid',
  'seccomp',
  'capabilities',
  'capability',
  '只读根文件系统',
  '权限提升',
  '特权模式',
  '非 root',
  '运行 uid',
  '运行 gid'
]

const trustedRegistryRoute = {
  target: { kind: 'route', tab: 'advancedSettings', subTab: 'resource', label: '构建源' },
  keywords: [
    'trusted registr',
    'approved registr',
    'allowed registr',
    '可信镜像仓库',
    '受信任镜像仓库'
  ]
}

const runtimeRouteTargets = [
  {
    target: { kind: 'route', tab: 'expansion', label: '手动伸缩' },
    keywords: [
      'resources.requests',
      'resources.limits',
      'resource request',
      'resource limit',
      'requests and limits',
      'cpu request',
      'cpu limit',
      'memory request',
      'memory limit',
      'cpu 内存',
      '资源限制',
      '资源 request',
      '资源配置'
    ]
  },
  {
    target: { kind: 'route', tab: 'advancedSettings', subTab: 'setting', label: '健康检测' },
    keywords: [
      'health',
      'probe',
      'liveness',
      'readiness',
      '健康检查',
      '健康检测',
      '探针',
      '存活',
      '就绪'
    ]
  },
  {
    target: { kind: 'route', tab: 'advancedSettings', subTab: 'mnt', label: '存储设置' },
    keywords: [
      'hostpath',
      'host path',
      'volume',
      'volumemount',
      'volume mount',
      '存储',
      '挂载'
    ]
  },
  {
    target: { kind: 'route', tab: 'advancedSettings', subTab: 'port', label: '端口设置' },
    keywords: [
      'containerport',
      'container port',
      '端口'
    ]
  },
  {
    target: { kind: 'route', tab: 'advancedSettings', subTab: 'setting', label: '其他设置' },
    keywords: [
      'hostnetwork',
      'host network',
      'hostipc',
      'host ipc',
      'dnspolicy',
      'dns policy',
      'dnsconfig',
      'node selector',
      'nodeselector',
      'affinity',
      'toleration',
      'tolerations'
    ]
  }
]

const getRuntimeIssueFixTarget = issue => {
  const text = issueSearchText(issue)
  if (matchesAny(text, trustedRegistryRoute.keywords)) {
    return trustedRegistryRoute.target
  }
  if (matchesAny(text, runtimeConfigKeywords)) {
    return runtimeConfigTarget
  }
  for (let index = 0; index < runtimeRouteTargets.length; index += 1) {
    const rule = runtimeRouteTargets[index]
    if (matchesAny(text, rule.keywords)) {
      return rule.target
    }
  }
  return runtimeConfigTarget
}

const buildComponentViewRoute = options => {
  const source = options || {}
  const teamName = firstText([source.teamName, source.team_name])
  const regionName = firstText([source.regionName, source.region_name])
  const appID = firstText([source.appID, source.app_id, source.groupID, source.group_id])
  const componentID = firstText([
    source.componentID,
    source.component_id,
    source.serviceAlias,
    source.service_alias,
    source.serviceID,
    source.service_id
  ])
  const tab = firstText([source.tab])
  if (!teamName || !regionName || !appID || !componentID || !tab) {
    return ''
  }
  const query = [
    'type=components',
    `componentID=${encodeURIComponent(componentID)}`,
    `tab=${encodeURIComponent(tab)}`
  ]
  const subTab = firstText([source.subTab, source.sub_tab])
  if (subTab) {
    query.push(`subTab=${encodeURIComponent(subTab)}`)
  }
  const refresh = firstText([source.refresh])
  if (refresh) {
    query.push(`refresh=${encodeURIComponent(refresh)}`)
  }
  return `/team/${encodeURIComponent(teamName)}/region/${encodeURIComponent(regionName)}/apps/${encodeURIComponent(appID)}/overview?${query.join('&')}`
}

export {
  buildComponentViewRoute,
  getRuntimeIssueFixTarget,
  issueSearchText
}
