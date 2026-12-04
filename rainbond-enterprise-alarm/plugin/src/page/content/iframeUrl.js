export function formatIframeBaseUrl(url = '') {
  const normalizedUrl = `${url || ''}`.trim()
  if (normalizedUrl.endsWith('/')) {
    return normalizedUrl.slice(0, -1)
  }
  return normalizedUrl
}

export function buildIframeSrc(baseUrl, routerKey, token, webVersion) {
  const normalizedBaseUrl = formatIframeBaseUrl(baseUrl)
  const hashRoute = routerKey || ''
  const query = []
  if (token) query.push(`token=${encodeURIComponent(token)}`)
  if (webVersion) query.push(`web_version=${encodeURIComponent(webVersion)}`)
  return `${normalizedBaseUrl}/${query.length ? `?${query.join('&')}` : ''}${hashRoute}`
}

export function buildIframeStyle() {
  return {
    width: '100%',
    height: '100%',
    border: 'none'
  }
}
