export function formatIframeBaseUrl(url = '') {
  const normalizedUrl = `${url || ''}`.trim()
  if (normalizedUrl.endsWith('/')) {
    return normalizedUrl.slice(0, -1)
  }
  return normalizedUrl
}

export function buildIframeSrc(baseUrl, routerKey) {
  const normalizedBaseUrl = formatIframeBaseUrl(baseUrl)
  const hashRoute = routerKey || ''
  return `${normalizedBaseUrl}/${hashRoute}`
}

export function buildIframeStyle() {
  return {
    width: '100%',
    height: '100%',
    border: 'none'
  }
}
