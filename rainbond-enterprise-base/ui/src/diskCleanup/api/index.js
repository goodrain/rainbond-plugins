import request from '../utils/request'
import requestId from '../utils/requestId'
let backendPlugin = 'rainbond-disk'
export const configureBackendPlugin = name => {
  if (/^rainbond-(disk|disk-cleanup|enterprise-base(?:-amd64|-arm64)?)$/i.test(name || '')) backendPlugin = name
}
const prefix = cluster => __CLEANUP_STANDALONE__ ? '/api/v1' : `/console/regions/${encodeURIComponent(cluster)}/backend/plugins/${encodeURIComponent(backendPlugin)}/api/v1`
const path = (cluster, suffix) => `${prefix(cluster)}/clusters/${encodeURIComponent(cluster)}/${suffix}`
const unwrap = response => response.data.data
export async function clusters(baseInfo = {}) {
  if (__CLEANUP_STANDALONE__) return unwrap(await request('/api/v1/clusters'))
  if (baseInfo.local_plugin_development === true && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) {
    return unwrap(await request(`${prefix(baseInfo.region_name || 'rainbond')}/clusters`))
  }
  if (baseInfo.enterprise_id) {
    const result = await request(`/console/enterprise/${encodeURIComponent(baseInfo.enterprise_id)}/regions`)
    return (result.data.data.list || []).map(region => ({ id: region.region_name, name: region.region_alias || region.region_name })).filter(region => region.id)
  }
  const query = new URLSearchParams(window.location.hash.split('?')[1] || '')
  const region = query.get('regionName') || baseInfo.region_name
  if (!region) throw new Error('REGION_REQUIRED')
  return [{ id: region, name: region }]
}
export const overview = async cluster => unwrap(await request(path(cluster, 'overview')))
export const policies = async cluster => unwrap(await request(path(cluster, 'policies')))
export const latest = async cluster => unwrap(await request(path(cluster, 'scans/latest')))
export const latestJob = async cluster => unwrap(await request(path(cluster, 'jobs/latest')))
export const latestTask = async cluster => unwrap(await request(path(cluster, 'tasks/latest')))
export const installation = async (cluster, signal) => {
  try {
    return unwrap(await request(`${prefix(cluster)}/installation`, { signal }))
  } catch (error) {
    // This bundled UI requires the matching cleanup runtime. A missing API on
    // an older platform must explain the prerequisite rather than show no data.
    if (error.response?.status === 404) return { protocol: 1, phase: 'unsupported', code: 'CLEANUP_PLATFORM_UPGRADE_REQUIRED' }
    throw error
  }
}
export const developmentRevision = async (region, signal) => unwrap(await request(`${prefix(region)}/development/revision`, { signal }))
const waitForPoll = (milliseconds, signal, deadline) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) return reject(new Error('REQUEST_CANCELLED'))
  const remaining = deadline - Date.now()
  if (remaining <= 0) return reject(new Error('TASK_TIMEOUT'))
  const abort = () => { clearTimeout(timer); reject(new Error('REQUEST_CANCELLED')) }
  const timer = setTimeout(() => {
    if (signal) signal.removeEventListener('abort', abort)
    resolve()
  }, Math.min(milliseconds, remaining))
  if (signal) signal.addEventListener('abort', abort, { once: true })
})
const readJob = async (url, signal, deadline) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal && signal.aborted) throw new Error('REQUEST_CANCELLED')
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('TASK_TIMEOUT')
    try {
      return unwrap(await request(url, { signal, timeout: Math.min(60000, remaining) }))
    } catch (error) {
      if (signal && signal.aborted) throw new Error('REQUEST_CANCELLED')
      const response = error && error.response
      const transient = [408, 429, 500, 502, 503, 504].includes(response && response.status) ||
        error && (error.code === 'ECONNABORTED' || error.code === 'ERR_NETWORK' || error.message === 'Network Error')
      if (!transient || attempt === 2) throw error
      const retryAfter = response && response.headers && response.headers['retry-after']
      const seconds = Number(retryAfter)
      const delay = retryAfter ? (Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now()) : 0
      await waitForPoll(Math.max(1000 * (attempt + 1), Number.isFinite(delay) ? delay : 0), signal, deadline)
    }
  }
}

export const waitForInstallation = async (cluster, signal, onUpdate) => {
  const deadline = Date.now() + 5 * 60 * 1000
  while (Date.now() < deadline) {
    const status = await installation(cluster, signal)
    if (onUpdate) onUpdate(status)
    if (status?.phase === 'ready') return status
    if (status?.phase === 'unsupported') throw new Error('CLEANUP_PLATFORM_UPGRADE_REQUIRED')
    if (Date.now() >= deadline) throw new Error('CLEANUP_INSTALLATION_TIMEOUT')
    await waitForPoll(3000, signal, deadline)
  }
  throw new Error('CLEANUP_INSTALLATION_TIMEOUT')
}

export const waitForJob = async (cluster, initial, signal, onUpdate) => {
  let job = initial
  if (onUpdate && job) onUpdate(job)
  const deadline = Date.now() + 12 * 60 * 1000
  while (job && ['queued', 'running'].includes(job.state)) {
    if (signal && signal.aborted) throw new Error('REQUEST_CANCELLED')
    if (Date.now() > deadline) throw new Error('TASK_TIMEOUT')
    await waitForPoll(1000, signal, deadline)
    const next = await readJob(path(cluster, `jobs/${encodeURIComponent(job.id)}`), signal, deadline)
    if (!next || next.id !== job.id || next.kind !== job.kind) throw new Error('TASK_FAILED')
    job = next
    if (onUpdate) onUpdate(job)
  }
  if (job && job.kind === 'gc' && !['queued', 'running'].includes(job.state)) return job
  if (job && ['execute', 'reconcile'].includes(job.kind) && job.task && !['queued', 'running'].includes(job.state)) return job
  if (!job || job.state !== 'succeeded') {
    const error = new Error(job && job.errorCode || 'TASK_FAILED')
    const code = job && job.errorCode
    error.response = { status: ['STATE_CHANGED', 'SELECTION_CONFLICT', 'VERIFY_SOURCE_REQUIRED'].includes(code) ? 409 : code === 'UNSUPPORTED_OPERATION' ? 422 : 503, data: { data: { errorCode: code } } }
    throw error
  }
  return job
}
export const scan = async (cluster, signal) => {
  const key = `scan-${requestId()}`
  const job = unwrap(await request.post(path(cluster, 'scans'), {}, { signal, headers: { 'Idempotency-Key': key } }))
  return (await waitForJob(cluster, job, signal)).scan
}
export const saveRule = async (cluster, category, revision, rule, acknowledgeShorterLogs, signal, scanOnly = false) => {
  let policy = unwrap(await request.put(path(cluster, `policies/${encodeURIComponent(category)}`), { revision, rule, acknowledgeShorterLogs, scanOnly }, { signal }))
  const deadline = Date.now() + 60000
  while (policy.applyStatus === 'applying') {
    if ((signal && signal.aborted) || Date.now() > deadline) throw new Error('POLICY_APPLY_PENDING')
    await new Promise(resolve => setTimeout(resolve, 1000))
    policy = unwrap(await request(path(cluster, 'policies'), { signal }))
  }
  if (policy.applyStatus === 'failed') throw new Error('POLICY_APPLY_FAILED')
  return policy
}
export const plan = async (cluster, scanId, selectedIds) => unwrap(await request.post(path(cluster, 'plans'), { scanId, selectedIds, automaticGC: true }))
export const execute = async (cluster, planId, planHash, key, signal, onUpdate) => {
  const job = unwrap(await request.post(path(cluster, 'tasks'), { planId, planHash }, { signal, headers: { 'Idempotency-Key': key } }))
  const done = await waitForJob(cluster, job, signal, onUpdate)
  return unwrap(await request(path(cluster, `tasks/${encodeURIComponent(done.task.id)}`), { signal }))
}

// Read-only source verification; it never resubmits the execution plan.
export const verifyTask = async (cluster, taskId, signal) => unwrap(await request.post(path(cluster, `tasks/${encodeURIComponent(taskId)}/verify`), {}, { signal }))

export const latestGC = async (cluster, signal) => unwrap(await request(path(cluster, 'gc/jobs/latest'), { signal }))
export const planGC = async (cluster, signal) => unwrap(await request.post(path(cluster, 'gc/plans'), {}, { signal }))
export const submitGC = async (cluster, plan, signal) => unwrap(await request.post(path(cluster, 'gc/jobs'), { planId: plan.id, planHash: plan.hash, confirmed: true }, { signal, headers: { 'Idempotency-Key': `gc-${plan.id}` } }))
export const resumeGC = async (cluster, id, signal) => unwrap(await request.post(path(cluster, `gc/jobs/${encodeURIComponent(id)}/resume`), {}, { signal }))

export const gcCapability = async (cluster, signal) => unwrap(await request(path(cluster, 'gc/capability'), { signal }))

// Resume only the persisted original task; never resubmit a deletion plan.
export const resumeTask = async (cluster, taskId, signal) => {
  const job = unwrap(await request.post(path(cluster, `tasks/${encodeURIComponent(taskId)}/resume`), {}, { signal }))
  if (!job || !['execute', 'reconcile'].includes(job.kind) || job.taskId !== taskId) throw new Error('TASK_FAILED')
  const done = await waitForJob(cluster, job, signal)
  if (!done.task || done.task.id !== taskId) throw new Error('TASK_FAILED')
  return unwrap(await request(path(cluster, `tasks/${encodeURIComponent(taskId)}`), { signal }))
}
