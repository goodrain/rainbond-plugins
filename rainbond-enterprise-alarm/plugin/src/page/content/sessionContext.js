const PLUGIN_ID = 'rainbond-enterprise-alarm';
const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function authStateForStatus(status) {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 404 || status === 405) return 'unsupported';
  return 'unavailable';
}

export async function checkAlarmSession(region, regionAppId, transport = fetch) {
  if (typeof region !== 'string' || !identifier.test(region)
      || typeof regionAppId !== 'string' || !identifier.test(regionAppId)) {
    return { state: 'unavailable' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await transport(`/console/regions/${encodeURIComponent(region)}/plugins/${PLUGIN_ID}/session-context`, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ region_app_id: regionAppId }),
      signal: controller.signal,
    });
    if (response.status !== 200) return { state: authStateForStatus(response.status) };
    const body = await response.json();
    const context = body && body.bean;
    if (!context || context.protocol !== 1 || !Number.isInteger(context.user_id) || context.user_id <= 0
        || typeof context.username !== 'string' || !context.username
        || typeof context.enterprise_id !== 'string' || !context.enterprise_id
        || context.region_name !== region || context.region_app_id !== regionAppId
        || context.plugin_id !== PLUGIN_ID || context.access !== true || context.role !== 'Admin') {
      return { state: 'unavailable' };
    }
    return { state: 'ready' };
  } catch (_) {
    return { state: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
