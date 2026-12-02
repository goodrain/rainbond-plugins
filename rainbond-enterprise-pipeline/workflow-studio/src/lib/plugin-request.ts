interface PluginRuntime {
  regionName?: string;
  enterpriseId?: string;
}

let regionName = '';
let enterpriseId = '';

export function getPluginRuntime() {
  return { regionName, enterpriseId };
}

export interface ConsoleEnvelope<T = Record<string, unknown>> {
  code: number;
  msg?: string;
  msg_show?: string;
  data: T;
}

export class OperationOutcomeUnknownError extends Error {
  readonly outcomeUnknown = true;
  constructor() {
    super('操作结果尚未确认，请先核对服务端列表或执行历史，避免重复提交');
    this.name = 'OperationOutcomeUnknownError';
  }
}

export function isOperationOutcomeUnknown(error: unknown): error is OperationOutcomeUnknownError {
  return error instanceof OperationOutcomeUnknownError;
}

class InvalidResponseError extends Error {}

function isWrite(init?: RequestInit) {
  return !['GET', 'HEAD', 'OPTIONS'].includes((init?.method || 'GET').toUpperCase());
}

export function configurePluginRuntime(runtime: PluginRuntime) {
  const region = runtime.regionName || '';
  if (region && !/^[A-Za-z0-9_-]{1,64}$/.test(region)) {
    throw new Error('插件集群信息无效');
  }
  regionName = region;
  const enterprise = runtime.enterpriseId || '';
  if (enterprise && !/^[A-Za-z0-9_-]{1,64}$/.test(enterprise)) throw new Error('插件企业信息无效');
  enterpriseId = enterprise;
}

function requestUrl(path: string) {
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { throw new Error('流水线请求路径无效'); }
  if (!path.startsWith('/api/v1/') || decoded.includes('\\') || decoded.includes('//') ||
      decoded.split(/[/?#]/).some(segment => segment === '.' || segment === '..')) {
    throw new Error('流水线请求路径无效');
  }
  if (!regionName) throw new Error('未获取到插件所在集群，请从平台功能扩展打开流水线');
  return `/console/regions/${encodeURIComponent(regionName)}/backend/plugins/rainbond-enterprise-pipeline${path}`;
}

function statusError(status: number) {
  if (status === 401) return new Error('登录已失效，请重新登录');
  if (status === 403) return new Error('没有访问此流水线的权限');
  if (status === 404) return new Error('流水线或执行记录不存在');
  return new Error(`流水线服务请求失败（HTTP ${status}）`);
}

async function request<T>(url: string, init: RequestInit, consume: (response: Response) => Promise<T>, readOnly = false): Promise<T> {
  const writeOperation = !readOnly && isWrite(init);
  const headers = new Headers(init.headers);
  headers.delete('Authorization');
  headers.set('Accept', 'application/json, text/yaml');
  if (init.body && !headers.has('Content-Type') && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const controller = new AbortController();
  const abort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) abort();
  else init.signal?.addEventListener('abort', abort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 30000);
  try {
    // The srcdoc inherits the Console origin; its existing session cookie is
    // sufficient. Host props and tokens are never copied into the iframe.
    const response = await fetch(url, { ...init, headers, credentials: 'same-origin', signal: controller.signal });
    if (!response.ok) {
      if (writeOperation && response.status >= 500) throw new OperationOutcomeUnknownError();
      if (response.status === 400 || response.status === 422) {
        const validation = await response.json().catch(() => null);
        if (typeof validation?.message === 'string') throw new Error(validation.message);
      }
      throw statusError(response.status);
    }
    if (response.headers.get('content-type')?.includes('text/html')) {
      throw new Error('登录已失效，请重新登录');
    }
    return await consume(response);
  } catch (error) {
    if (error instanceof OperationOutcomeUnknownError) throw error;
    if (writeOperation && (controller.signal.aborted || error instanceof TypeError || error instanceof InvalidResponseError)) {
      throw new OperationOutcomeUnknownError();
    }
    if (controller.signal.aborted && !init.signal?.aborted) throw new Error('流水线请求超时，请稍后重试');
    if (error instanceof TypeError) throw new Error('无法连接流水线服务，请稍后重试');
    throw error;
  } finally {
    window.clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
  }
}

export async function pluginRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return request(requestUrl(path), init || {}, async response => {
    let payload: { code?: number; message?: string; data?: T };
    try { payload = await response.json(); } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new InvalidResponseError('流水线服务返回了无法识别的响应');
    }
    if (!payload || typeof payload !== 'object' || payload.code !== 200 || !('data' in payload)) {
      if (payload?.code && payload.code >= 400) {
        if (payload.code >= 500) {
          if (isWrite(init)) throw new OperationOutcomeUnknownError();
          throw new Error('流水线服务暂时不可用，请稍后重试');
        }
        throw new Error(payload.message || '流水线操作失败');
      }
      throw new InvalidResponseError('流水线服务返回了无法识别的响应');
    }
    return payload.data as T;
  });
}

export async function pluginRequestText(path: string, init?: RequestInit): Promise<string> {
  return request(requestUrl(path), init || {}, response => response.text());
}

export async function consoleRequest<T = Record<string, unknown>>(
  path: string, options: { signal?: AbortSignal } = {},
): Promise<ConsoleEnvelope<T>> {
  if (!enterpriseId) throw new Error('未获取到当前企业，无法加载选择列表');
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { throw new Error('选择列表请求路径无效'); }
  if (decoded.includes('\\') || decoded.includes('//') || decoded.split(/[/?#]/).some(value => value === '.' || value === '..')) {
    throw new Error('选择列表请求路径无效');
  }
  const pathname = path.split('?')[0];
  const enterprisePrefix = `/console/enterprise/${encodeURIComponent(enterpriseId)}/`;
  const enterpriseRead = pathname.startsWith(enterprisePrefix) &&
    /^(teams|regions|apps|app-models|app-model\/[A-Za-z0-9_-]+|cloud\/markets(?:\/[^/]+\/app-models(?:\/[A-Za-z0-9_-]+\/versions)?)?|team\/[A-Za-z0-9_-]+\/app\/\d+\/domain)$/.test(pathname.slice(enterprisePrefix.length));
  const teamRead = /^\/console\/teams\/[A-Za-z0-9_-]+\/(arch|region\/query|overview\/groups|groups(?:\/\d+\/gateway)?|regions\/[A-Za-z0-9_-]+\/apps)$/.test(pathname);
  const gatewayRead = /^\/console\/api-gateway\/v1\/[A-Za-z0-9_-]+\/routes\/http$/.test(pathname);
  if (!enterpriseRead && !teamRead && !gatewayRead) throw new Error('选择列表请求路径不属于当前企业的只读范围');
  return request(path, { signal: options.signal, method: 'GET', headers: { 'X-Region-Name': regionName } }, async response => {
    let payload: ConsoleEnvelope<T>;
    try { payload = await response.json(); } catch { throw new Error('选择列表响应格式无效'); }
    if (!payload || payload.code !== 200 || !('data' in payload)) {
      throw new Error(payload?.msg_show || '无法加载选择列表');
    }
    return payload;
  });
}

// These two existing endpoints use POST to query the configured directory.
// Limit the exception to exact read endpoints; arbitrary plugin writes still
// use pluginRequest and retain its unknown-outcome protection.
export async function pluginLookupRequest<T>(path: string, body: unknown, options: { signal?: AbortSignal } = {}): Promise<T> {
  if (!['/api/v1/lark/departments', '/api/v1/lark/departments/employees'].includes(path)) {
    throw new Error('通讯录查询路径无效');
  }
  return request(requestUrl(path), {
    signal: options.signal, method: 'POST', body: JSON.stringify(body),
  }, async response => {
    const payload = await response.json();
    if (!payload || ![0, 200].includes(payload.code) || !('data' in payload)) {
      throw new Error('无法加载飞书通讯录，请检查集成配置');
    }
    return payload.data as T;
  }, true);
}
