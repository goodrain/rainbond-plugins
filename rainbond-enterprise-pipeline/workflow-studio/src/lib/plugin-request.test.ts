import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configurePluginRuntime, pluginRequest, pluginRequestText, OperationOutcomeUnknownError } from './plugin-request';

const fetchMock = vi.fn();
const response = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers({ 'content-type': 'application/json' }),
  json: async () => body,
});

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  configurePluginRuntime({ regionName: 'arm-test' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('plugin requests through the Console', () => {
  it('uses the selected region and existing session without forwarding a token', async () => {
    fetchMock.mockResolvedValue(response({ code: 200, data: { items: [] } }));
    await expect(pluginRequest('/api/v1/workflows/templates')).resolves.toEqual({ items: [] });
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe('/console/regions/arm-test/backend/plugins/rainbond-enterprise-pipeline/api/v1/workflows/templates');
    expect(options.credentials).toBe('same-origin');
    expect(new Headers(options.headers).has('Authorization')).toBe(false);
  });

  it('never defaults an unknown region to another cluster', async () => {
    configurePluginRuntime({});
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow(/集群/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['https://example.com/api/v1/workflows', '/api/v1/../users', '/api/v1/%2e%2e/users', '/api/v1//users'])('rejects paths outside the plugin API: %s', async (path) => {
    await expect(pluginRequest(path)).rejects.toThrow(/路径/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports application errors even when HTTP succeeds', async () => {
    fetchMock.mockResolvedValue(response({ code: 400, message: '名称不能为空' }));
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow('名称不能为空');
  });

  it.each([401, 403, 500])('handles HTTP %s without exposing server details', async (status) => {
    fetchMock.mockResolvedValue(response({ message: 'internal server diagnostic' }, status));
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow();
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.not.toThrow('internal server diagnostic');
  });

  it('exports YAML as text rather than expecting a JSON envelope', async () => {
    fetchMock.mockResolvedValue({ ...response(null), text: async () => 'name: test\nstages: []\n' });
    await expect(pluginRequestText('/api/v1/workflows/templates/test/export')).resolves.toBe('name: test\nstages: []\n');
  });

  it('surfaces network failures without supplying example data', async () => {
    fetchMock.mockRejectedValue(new TypeError('network failure'));
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow(/连接/);
  });

  it('shows public validation failures returned with HTTP 400', async () => {
    fetchMock.mockResolvedValue(response({ code: 400, message: '定时表达式无效' }, 400));
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow('定时表达式无效');
  });

  it('rejects malformed responses and never treats them as an empty list', async () => {
    fetchMock.mockResolvedValue({ ...response(null), json: async () => { throw new SyntaxError('invalid JSON'); } });
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow(/无法识别/);
    fetchMock.mockResolvedValue(response({ code: 200 }));
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow(/无法识别/);
  });

  it('does not expose internal errors in a successful HTTP envelope', async () => {
    fetchMock.mockResolvedValue(response({ code: 500, message: 'private diagnostic' }));
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow(/暂时不可用/);
  });

  it('handles login HTML instead of parsing it as workflow data', async () => {
    fetchMock.mockResolvedValue({ ...response(null), headers: new Headers({ 'content-type': 'text/html' }) });
    await expect(pluginRequest('/api/v1/workflows/templates')).rejects.toThrow(/登录/);
  });

  it('rejects a region containing a URL or path', () => {
    expect(() => configurePluginRuntime({ regionName: '../other' })).toThrow(/集群/);
  });

  it('does not replace multipart boundaries and uses JSON for string request bodies', async () => {
    fetchMock.mockResolvedValue(response({ code: 200, data: {} }));
    await pluginRequest('/api/v1/workflows/templates', { method: 'POST', body: new FormData() });
    expect(new Headers(fetchMock.mock.calls[0][1].headers).has('Content-Type')).toBe(false);
    await pluginRequest('/api/v1/workflows/templates', { method: 'POST', body: '{}' });
    expect(new Headers(fetchMock.mock.calls[1][1].headers).get('Content-Type')).toBe('application/json');
  });

  it('propagates caller cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockImplementation((_url, init) => init.signal.aborted ? Promise.reject(new DOMException('cancelled', 'AbortError')) : Promise.resolve(response({ code: 200, data: {} })));
    await expect(pluginRequest('/api/v1/workflows/templates', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps the timeout active while the JSON body is being read', async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_url, init) => Promise.resolve({ ...response(null), json: () => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }) }));
    const request = pluginRequest('/api/v1/workflows/templates');
    const rejected = expect(request).rejects.toThrow(/超时/);
    await vi.advanceTimersByTimeAsync(30001);
    await rejected;
  });

  it('does not call an unconfirmed write a retryable failure', async () => {
    for (const answer of [
      () => Promise.reject(new TypeError('connection reset')),
      () => Promise.resolve(response({ message: 'internal diagnostic' }, 500)),
      () => Promise.resolve(response({ code: 500 })),
      () => Promise.resolve(response({ code: 200 })),
      () => Promise.resolve({ ...response(null), json: async () => { throw new SyntaxError('truncated'); } }),
    ]) {
      fetchMock.mockImplementation(answer);
      await expect(pluginRequest('/api/v1/workflows/templates/test/execute', { method: 'POST' }))
        .rejects.toBeInstanceOf(OperationOutcomeUnknownError);
    }
  });

  it('keeps an explicit write validation rejection distinct from an unknown result', async () => {
    fetchMock.mockResolvedValue(response({ code: 400, message: '名称不能为空' }, 400));
    try {
      await pluginRequest('/api/v1/workflows/templates', { method: 'POST', body: '{}' });
      throw new Error('request unexpectedly succeeded');
    } catch (error) {
      expect(error).not.toBeInstanceOf(OperationOutcomeUnknownError);
      expect((error as Error).message).toBe('名称不能为空');
    }
  });
});
