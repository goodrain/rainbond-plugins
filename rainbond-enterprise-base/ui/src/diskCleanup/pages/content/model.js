export const categories = [
  { key: 'nodeResources', icon: 'hdd', fields: ['imageIdleDays', 'cacheIdleDays', 'dependencyIdleDays', 'retentionDays'] },
  { key: 'templates', icon: 'appstore', fields: ['keepCount', 'idleDays'] },
  { key: 'rollbacks', icon: 'history', fields: ['keepCount', 'idleDays'] },
  { key: 'registry_unreferenced', icon: 'container', fields: ['idleDays'] },
  { key: 'logs', icon: 'file-text', fields: ['retentionDays'] },
  { key: 'uploads', icon: 'file-zip', fields: ['idleDays'] }
]
export const minimumRuleValue = (key, field) => ((key === 'registry_unreferenced' && field === 'idleDays') || (key === 'nodeResources' && field === 'imageIdleDays') ? 0 : 1)
export const validRule = (key, rule) => !!rule && categories.find(c => c.key === key).fields.every(field => Number.isInteger(rule[field]) && rule[field] >= minimumRuleValue(key, field) && rule[field] <= (field === 'keepCount' ? 50 : 365))
export const normalizeResource = row => ({ ...row, size: row.sizeKnown === false || !Number.isFinite(row.sizeBytes) || row.sizeBytes < 0 ? null : row.sizeBytes / 1024 ** 3, actions: row.actions || [] })
export const normalizeTaskResult = task => task ? ({
  id: task.id,
  cleanupState: task.cleanupState,
  cleanupError: task.cleanupError,
  gc: task.gc || null,
  canResume: task.canResume === true,
  verification: task.verification || null,
  metadataOnly: !!task.metadataOnly,
  state: ['succeeded', 'partial', 'failed', 'awaiting_gc', 'needs_verification'].includes(task.state) ? task.state : 'needs_verification',
  count: task.count || 0,
  logicalSize: (task.logicalBytes === undefined ? task.sizeBytes || 0 : task.logicalBytes) / 1024 ** 3,
  reclaimedSize: task.reclaimedBytes === undefined || task.reclaimedBytes === null ? null : task.reclaimedBytes / 1024 ** 3,
  items: task.items || []
}) : null
export const normalizePlan = plan => ({ ...plan, size: plan.sizeBytes / 1024 ** 3, items: plan.items.map(normalizeResource), actions: plan.actions || [] })
export const summarize = rows => rows.reduce((sum, row) => ({ count: sum.count + 1, direct: sum.direct + (row.decision === 'direct' ? row.size : 0), conditional: sum.conditional + (row.decision === 'conditional' ? row.size : 0) }), { count: 0, direct: 0, conditional: 0 })
// Display-only provisional totals. The confirmation always uses the Go plan response.
export const selectedSummary = (rows, selectedIds) => {
  const ids = new Set(selectedIds)
  const items = rows.filter(row => ids.has(row.id))
  return { items, size: items.reduce((n, row) => n + row.size, 0), actions: [...new Map(items.flatMap(row => row.actions || []).map(ref => [ref.key, ref])).values()] }
}

export const resourcesFromScan = snapshot => (snapshot ? snapshot.inventory || snapshot.items || [] : []).map(normalizeResource)

// Resource coverage belongs to the persisted scan, not a provider's process cache.
// Keep current overview-only sources such as node capacity alongside that snapshot.
export const overviewWithScan = (overview, snapshot) => ({
  ...overview,
  sources: [...new Map([...(overview.sources || []), ...((snapshot && snapshot.sources) || [])].map(source => [source.source, source])).values()]
})

// Scan decisions remain visible in read-only mode; execution permissions are separate.
export const cleanupCandidates = rows => rows.filter(row => ['direct', 'conditional'].includes(row.decision))

export const candidateAssessmentIncomplete = (rows, overview, category) => {
  if (rows.some(row => row.category === category && ['direct', 'conditional'].includes(row.decision))) return false
  const sources = (overview.sources || []).filter(source => source.category === category)
  const coverageIncomplete = sources.length
    ? sources.some(source => !['ready', 'not_installed'].includes(source.status))
    : !(overview.capabilities || []).some(capability => capability.category === category && capability.status === 'ready')
  if (sources.length) return coverageIncomplete
  return coverageIncomplete || rows.some(row => row.category === category &&
    (row.protection === 'reference_unknown' || ['reference_unknown', 'unavailable', 'unknown'].includes(row.reason)))
}

export const formatResourceSize = bytes => {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes === 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  const unit = Math.min(Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))), units.length - 1)
  const value = bytes / 1024 ** unit
  return `${value.toFixed(unit === 0 ? 0 : value < 10 ? 2 : 1)} ${units[unit]}`
}

export const canExecuteResource = (row, overview) => !!overview && !overview.readOnly &&
  ['direct', 'conditional'].includes(row.decision) &&
  (overview.capabilities || []).some(capability => capability.category === row.category && capability.canDelete === true)

// Rules determine candidates; read-only mode only controls execution.
export const visibleResources = (rows, overview) => !overview ? [] : cleanupCandidates(rows)

// A restored scan must match the currently persisted policy before selection.
export const scanPolicyDirty = (snapshot, revision) => snapshot && snapshot.policyRevision !== revision ? categories.map(category => category.key) : []

// Unknown rows must neither erase known measurements nor count as zero bytes.
export const resourceSizeSummary = rows => rows.reduce((sum, row) => row.size === null
  ? { ...sum, unknown: sum.unknown + 1 }
  : { ...sum, bytes: sum.bytes + row.sizeBytes, known: sum.known + 1 }, { bytes: 0, known: 0, unknown: 0 })

export const formatInodeCount = count => Number.isSafeInteger(count) && count >= 0 ? count.toLocaleString() : '—'

// Only render known diagnostic codes. Upstream messages can contain private data.
export const operationErrorKey = error => {
  const response = error && error.response
  const code = response && response.data && response.data.data && response.data.data.errorCode || error && error.message
  const known = {
    VERIFY_SOURCE_REQUIRED: 'verificationRequired', INTERRUPTED_VERIFY_SOURCE: 'verificationRequired',
    INTERRUPTED_SCAN: 'scanInterrupted',
    POLICY_APPLY_PENDING: 'policyPending', SELECTION_CONFLICT: 'selectionConflict', STATE_CHANGED: 'policyChanged',
    TIMEOUT: 'jobTimeout', TASK_TIMEOUT: 'requestTimeout', SOURCE_ERROR: 'sourceOperationError',
    UNSUPPORTED_OPERATION: 'unsupportedOperation', FORBIDDEN: 'operationForbidden', AUTHORIZATION_EXPIRED: 'operationUnauthorized'
  }
  if (Object.prototype.hasOwnProperty.call(known, code)) return known[code]
  if (error && error.code === 'ECONNABORTED') return 'requestTimeout'
  return ({ 401: 'operationUnauthorized', 403: 'operationForbidden', 409: 'policyChanged', 502: 'gatewayUnavailable', 503: 'gatewayUnavailable', 504: 'requestTimeout' })[response && response.status] || 'operationError'
}

// These are observed changes on one target filesystem, never summed across
// overlapping operations or treated as an exact attribution to deleted files.
export const storageChangeSummary = change => {
  if (!change || !change.storageId || !change.nodeUid || !change.before || !change.after) return null
  const { before, after } = change
  const counters = [before.availableBytes, after.availableBytes, before.rootDevice, after.rootDevice, before.rootInode, after.rootInode]
  if (!counters.every(value => Number.isSafeInteger(value) && value >= 0) || !before.rootInode ||
      before.rootDevice !== after.rootDevice || before.rootInode !== after.rootInode) return null
  const start = Date.parse(before.observedAt)
  const end = Date.parse(after.observedAt)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  const inodeKnown = [before.totalInodes, after.totalInodes].every(value => Number.isSafeInteger(value) && value > 0) &&
    [before.freeInodes, after.freeInodes].every(value => Number.isSafeInteger(value) && value >= 0) &&
    before.freeInodes <= before.totalInodes && after.freeInodes <= after.totalInodes
  return { bytes: after.availableBytes - before.availableBytes, inodes: inodeKnown ? after.freeInodes - before.freeInodes : null }
}
