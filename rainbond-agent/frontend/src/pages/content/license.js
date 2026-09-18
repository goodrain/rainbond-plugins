export const INITIAL_LICENSE_STATUS = {
  state: 'loading',
  valid: false,
  reason: '',
  expireAt: 0,
}
export function normalizeEnterpriseLicense(response, enterpriseId, httpStatus) {
  const envelope = response && response.data ? response.data : response || {}
  const payload = envelope && envelope.data ? envelope.data : envelope
  const bean = payload && payload.bean ? payload.bean : payload
  if (httpStatus && httpStatus !== 400) {
    return {
      ...INITIAL_LICENSE_STATUS,
      state: 'unavailable',
      reason: 'license_status_unavailable',
    }
  }
  if (!bean || typeof bean !== 'object') {
    return {
      ...INITIAL_LICENSE_STATUS,
      state: httpStatus === 400 ? 'invalid' : 'unavailable',
      reason: httpStatus === 400 ? 'no_license_configured' : 'license_status_unavailable',
    }
  }
  const licenseEnterpriseId = String(bean.enterprise_id || '')
  const expireAt = Number(bean.expire_at || 0)
  const nowSeconds = Math.floor(Date.now() / 1000)
  const enterpriseMatches = !licenseEnterpriseId || licenseEnterpriseId === String(enterpriseId || '')
  const valid = bean.valid === true && enterpriseMatches && (!expireAt || expireAt >= nowSeconds)
  return {
    state: valid ? 'valid' : 'invalid',
    valid,
    reason: !enterpriseMatches ? 'enterprise_mismatch' : String(bean.reason || ''),
    expireAt,
    tier: bean.tier || '',
    company: bean.company || '',
  }
}

export function licenseReasonText(status = {}) {
  if (status.state === 'unavailable') return '暂时无法确认当前平台授权状态，请稍后重试。'
  const reason = String(status.reason || '').toLowerCase()
  if (reason.includes('expired')) return '当前平台授权已过期，请更新授权后继续使用。'
  if (reason.includes('not yet') || reason.includes('not_yet')) return '当前平台授权尚未生效。'
  if (reason.includes('enterprise') || reason.includes('mismatch')) return '当前授权与平台企业不匹配。'
  return '当前平台尚未获得有效商业授权。'
}
