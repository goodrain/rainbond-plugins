import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isOperationOutcomeUnknown, pluginRequest, pluginRequestText } from './plugin-request';
import {
  cancelWorkflowExecution, createWorkflow, deleteWorkflow, executeWorkflow, exportWorkflowYaml,
  getWorkflow, getWorkflowExecution, getWorkflowLogs, importWorkflowYaml, listWorkflowExecutions,
  listWorkflows, saveWorkflow,
} from './pipeline-api';

vi.mock('./plugin-request', async () => ({
  ...await vi.importActual<typeof import('./plugin-request')>('./plugin-request'),
  pluginRequest: vi.fn(), pluginRequestText: vi.fn(),
}));
const request = vi.mocked(pluginRequest);
const textRequest = vi.mocked(pluginRequestText);
const rawTemplate = (uuid = 'real-uuid') => ({
  uuid, id: 99, name: uuid, description: '后端记录', createdAt: '2026-12-01T09:00:00Z', stages: [], triggers: [],
});

beforeEach(() => vi.resetAllMocks());

describe('pipeline API integration adapter', () => {
  it('uses an empty server list without example records', async () => {
    request.mockResolvedValue({ items: null, total: 0 });
    expect(await listWorkflows()).toEqual([]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('reads all template pages and real latest execution summaries', async () => {
    request.mockImplementation(async path => {
      if (path.endsWith('templates?page=1&pageSize=100')) return { items: [rawTemplate('a'), rawTemplate('b')], total: 3 };
      if (path.endsWith('templates?page=2&pageSize=100')) return { items: [rawTemplate('c')], total: 3 };
      if (path.includes('/a/executions')) return { total: 9, items: [{ workflowCrName: 'wf-a', phase: 'Succeeded', startedAt: '2026-12-01T09:00:00Z' }] };
      return { total: 0, items: null };
    });
    const workflows = await listWorkflows();
    expect(workflows.map(workflow => workflow.id)).toEqual(['a', 'b', 'c']);
    expect(workflows[0]).toMatchObject({ executionCount: 9, status: 'success', lastExecutedAt: new Date('2026-12-01T09:00:00Z') });
    expect(workflows[1].executionCount).toBe(0);
    expect(request).toHaveBeenCalledTimes(5);
  });

  it('creates a persisted template using the returned UUID and forwards cancellation signals', async () => {
    request.mockResolvedValue(rawTemplate());
    const controller = new AbortController();
    const result = await createWorkflow({ name: '创建', description: '说明' }, { signal: controller.signal });
    expect(result.id).toBe('real-uuid');
    expect(request).toHaveBeenCalledWith('/api/v1/workflows/templates', expect.objectContaining({
      method: 'POST', signal: controller.signal,
      body: JSON.stringify({ name: '创建', description: '说明', stages: [], triggers: [] }),
    }));
  });

  it('saves by UUID and reloads server data rather than inventing a successful local record', async () => {
    request.mockResolvedValue(rawTemplate());
    const workflow = await getWorkflow('real-uuid');
    request.mockClear();
    request.mockResolvedValueOnce({ message: 'Template updated successfully' }).mockResolvedValueOnce(rawTemplate());
    await saveWorkflow({ ...workflow, name: '真实保存' });
    expect(request.mock.calls[0]).toEqual(['/api/v1/workflows/templates/real-uuid', expect.objectContaining({ method: 'PUT' })]);
    expect(request.mock.calls[1][0]).toBe('/api/v1/workflows/templates/real-uuid');
  });

  it('executes once and immediately returns the real committed execution ID', async () => {
    request.mockResolvedValue({ executionId: 'wf-real-123', workflowCrName: 'wf-real-123', status: 'Pending' });
    const execution = await executeWorkflow('real-uuid');
    expect(execution).toMatchObject({ id: 'wf-real-123', workflowId: 'real-uuid', phase: 'Pending', startedAt: null });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('/api/v1/workflows/templates/real-uuid/execute', expect.objectContaining({ method: 'POST' }));
  });

  it('preserves actual cancellation and logs from the backend', async () => {
    request.mockResolvedValueOnce({ workflowCrName: 'wf-real', phase: 'Cancelled' });
    expect((await getWorkflowExecution('wf-real')).status).toBe('cancelled');
    request.mockResolvedValueOnce({ logs: '真实日志\n下一行' });
    expect(await getWorkflowLogs('wf-real')).toBe('真实日志\n下一行');
    request.mockResolvedValueOnce({ message: 'Execution cancelled successfully' });
    await cancelWorkflowExecution('wf-real');
    expect(request).toHaveBeenLastCalledWith('/api/v1/workflows/executions/wf-real/cancel', expect.objectContaining({ method: 'POST' }));
  });

  it('loads paginated history using CR names instead of database row IDs', async () => {
    request.mockResolvedValueOnce({ total: 1, items: [{ id: 44, workflowCrName: 'wf-real', phase: 'Failed', workflowName: '真实名称' }] });
    expect(await listWorkflowExecutions('real-uuid')).toEqual([expect.objectContaining({ id: 'wf-real', workflowId: 'real-uuid', status: 'error' })]);
  });

  it('imports and exports through the YAML endpoints and fetches the assigned UUID', async () => {
    request.mockResolvedValueOnce({ uuid: 'new-uuid' }).mockResolvedValueOnce(rawTemplate('new-uuid'));
    expect((await importWorkflowYaml('name: 测试\nstages: []')).id).toBe('new-uuid');
    expect(request.mock.calls[0]).toEqual(['/api/v1/workflows/templates/import', expect.objectContaining({
      method: 'POST', body: 'name: 测试\nstages: []', headers: { 'Content-Type': 'text/yaml' },
    })]);
    textRequest.mockResolvedValue('name: 测试\nstages: []');
    expect(await exportWorkflowYaml('new-uuid')).toBe('name: 测试\nstages: []');
  });

  it.each(['', 'name: [invalid', 'stages: []', 'name: unsupported\nstages:\n- name: stage\n  tasks:\n  - name: task\n    type: shell\n    config: {}'])('rejects invalid YAML without creating an unreadable template', async yaml => {
    await expect(importWorkflowYaml(yaml)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects incomplete pagination instead of silently dropping records', async () => {
    request.mockResolvedValue({ items: [], total: 2 });
    await expect(listWorkflows()).rejects.toThrow('分页数据不完整');
    request.mockResolvedValue({ items: [], total: -1 });
    await expect(listWorkflows()).rejects.toThrow('分页记录数量无效');
  });

  it('deletes persisted records and rejects IDs that could change the request path', async () => {
    request.mockResolvedValue({ message: 'Template deleted successfully' });
    await deleteWorkflow('real-uuid');
    expect(request).toHaveBeenCalledWith('/api/v1/workflows/templates/real-uuid', expect.objectContaining({ method: 'DELETE' }));
    request.mockClear();
    await expect(getWorkflow('../other')).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('does not disguise backend failures as an empty list or replay mutations', async () => {
    request.mockRejectedValue(new Error('后端不可用'));
    await expect(listWorkflows()).rejects.toThrow('后端不可用');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockClear();
    await expect(executeWorkflow('real-uuid')).rejects.toThrow('后端不可用');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('preserves a committed creation ID when its returned template cannot be decoded', async () => {
    request.mockResolvedValue({ uuid: 'created-id' });
    const error = await createWorkflow({ name: 'created', description: '' }).catch(cause => cause);
    expect(isOperationOutcomeUnknown(error)).toBe(true);
    expect(error.resourceId).toBe('created-id');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not invite another import when a successful import cannot be reloaded', async () => {
    request.mockResolvedValueOnce({ uuid: 'created-id' }).mockRejectedValueOnce(new Error('read unavailable'));
    const error = await importWorkflowYaml('name: created\nstages: []').catch(cause => cause);
    expect(isOperationOutcomeUnknown(error)).toBe(true);
    expect(error.resourceId).toBe('created-id');
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('marks a committed save separately when follow-up reading fails', async () => {
    request.mockResolvedValueOnce(rawTemplate());
    const workflow = await getWorkflow('real-uuid');
    request.mockResolvedValueOnce({ message: 'updated' }).mockRejectedValueOnce(new Error('read unavailable'));
    const error = await saveWorkflow(workflow).catch(cause => cause);
    expect(isOperationOutcomeUnknown(error)).toBe(true);
    expect(error.resourceId).toBe('real-uuid');
    expect(request.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  });

  it('does not present a malformed execution acknowledgment as safe to retry', async () => {
    request.mockResolvedValue({});
    const error = await executeWorkflow('real-uuid').catch(cause => cause);
    expect(isOperationOutcomeUnknown(error)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
