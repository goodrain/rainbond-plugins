import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, createMemoryRouter, RouterProvider } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';
import { vi, beforeEach, afterEach, describe, it, expect } from 'vitest';
import WorkflowListPage from './WorkflowList';
import WorkflowHistory from './WorkflowHistory';
import WorkflowMonitor from './WorkflowMonitor';
import * as api from '@/lib/pipeline-api';
import { OperationOutcomeUnknownError } from '@/lib/plugin-request';

const { navigate } = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock('react-router-dom', async (original) => ({ ...await original<typeof import('react-router-dom')>(), useNavigate: () => navigate }));
vi.mock('@/components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/ui/scroll-area', () => ({ ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('@/components/workflow/editor/MonitorCanvas', () => ({ MonitorCanvas: ({ stages }: { stages: { name: string }[] }) => <div>{stages.map((s) => <span key={s.name}>{s.name}</span>)}</div> }));
vi.mock('@/components/workflow/CreateWorkflowDialog', () => ({ CreateWorkflowDialog: ({ open, onSubmit }: { open: boolean; onSubmit: (value: { name: string; description: string }) => Promise<void> }) => open ? <button onClick={() => { void onSubmit({ name: '新增真实流程', description: '服务器保存' }).catch(() => undefined); }}>提交真实流程</button> : null }));
vi.mock('@/components/workflow/ViewYamlDialog', () => ({ ViewYamlDialog: () => null }));
vi.mock('@/lib/pipeline-api', () => ({
  listWorkflows: vi.fn(), getWorkflow: vi.fn(), createWorkflow: vi.fn(), deleteWorkflow: vi.fn(), importWorkflowYaml: vi.fn(), executeWorkflow: vi.fn(),
  listWorkflowExecutions: vi.fn(), getWorkflowExecution: vi.fn(), getWorkflowLogs: vi.fn(), cancelWorkflowExecution: vi.fn(),
  isExecutionActive: (execution: { phase: string }) => ['Pending', 'Running', 'Waiting'].includes(execution.phase),
}));
const workflow = { id: 'server-uuid', name: '后端真实流水线', description: '实际内容', status: 'pending' as const, executionCount: 0, lastExecutedAt: null, createdAt: new Date('2026-12-01'), stages: [], triggers: [] };
const execution = { id: 'workflow-server-run', workflowId: 'server-uuid', workflowName: '后端真实流水线', status: 'running' as const, phase: 'Running', triggerType: 'manual', triggeredBy: '', startedAt: new Date('2026-12-01T10:00:00Z'), completedAt: null, createdAt: new Date('2026-12-01T10:00:00Z'), duration: null, nodeStatuses: {}, stages: [{ id: 'stage-one', name: '实际执行阶段', taskLayout: 'serial' as const, tasks: [] }] };
function mount(page: React.ReactNode, route = '/workflows', path = '/workflows') {
  return render(<TooltipProvider><MemoryRouter initialEntries={[route]}><Routes><Route path={path} element={page} /></Routes></MemoryRouter></TooltipProvider>);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listWorkflows).mockResolvedValue([workflow]);
  vi.mocked(api.getWorkflow).mockResolvedValue(workflow);
  vi.mocked(api.getWorkflowExecution).mockResolvedValue(execution);
  vi.mocked(api.getWorkflowLogs).mockResolvedValue('服务器执行日志');
  vi.mocked(api.listWorkflowExecutions).mockResolvedValue([execution]);
  vi.mocked(api.createWorkflow).mockResolvedValue(workflow);
  vi.mocked(api.executeWorkflow).mockResolvedValue(execution);
  vi.mocked(api.deleteWorkflow).mockResolvedValue(undefined);
  vi.mocked(api.cancelWorkflowExecution).mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('live workflow list', () => {
  it('shows server data without built-in demo rows', async () => {
    mount(<WorkflowListPage />);
    expect(await screen.findByRole('button', { name: workflow.name })).toBeInTheDocument();
    expect(screen.queryByText('生产环境部署')).not.toBeInTheDocument();
  });
  it('shows an actionable read error without sample fallback', async () => {
    vi.mocked(api.listWorkflows).mockRejectedValue(new Error('接口不可用'));
    mount(<WorkflowListPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('接口不可用');
    expect(screen.queryByText('生产环境部署')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(api.listWorkflows).toHaveBeenCalledTimes(2));
  });
  it('waits for persisted creation and uses its server UUID', async () => {
    let resolve: (value: typeof workflow) => void;
    vi.mocked(api.createWorkflow).mockImplementation(() => new Promise((done) => { resolve = done; }));
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '创建流水线' }));
    fireEvent.click(screen.getByRole('button', { name: '提交真实流程' }));
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => resolve!({ ...workflow, id: 'persisted-uuid' }));
    expect(navigate).toHaveBeenCalledWith('/workflows/persisted-uuid/edit');
  });
  it('navigates to the actual execution returned by the server', async () => {
    vi.mocked(api.executeWorkflow).mockResolvedValue(execution);
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '执行 后端真实流水线' }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/workflows/server-uuid/monitor?execution=workflow-server-run'));
  });
  it('does not navigate when execution fails', async () => {
    vi.mocked(api.executeWorkflow).mockRejectedValue(new Error('执行失败'));
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '执行 后端真实流水线' }));
    await waitFor(() => expect(api.executeWorkflow).toHaveBeenCalledTimes(1));
    expect(navigate).not.toHaveBeenCalled();
  });
  it('confirms deletion and retains the row after failure', async () => {
    vi.mocked(api.deleteWorkflow).mockRejectedValue(new Error('删除失败'));
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '删除 后端真实流水线' }));
    expect(api.deleteWorkflow).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(api.deleteWorkflow).toHaveBeenCalledTimes(1));
    expect(screen.getByText(workflow.name, { selector: 'button' })).toBeInTheDocument();
  });
  it('shows an empty state when the server has no workflows', async () => {
    vi.mocked(api.listWorkflows).mockResolvedValue([]);
    mount(<WorkflowListPage />);
    await waitFor(() => expect(screen.queryByText('正在加载流水线…')).not.toBeInTheDocument());
    expect(screen.queryByText('生产环境部署')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
  it('blocks repeated execute clicks while a mutation is pending', async () => {
    vi.mocked(api.executeWorkflow).mockImplementation(() => new Promise(() => undefined));
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    const button = screen.getByRole('button', { name: '执行 后端真实流水线' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.executeWorkflow).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
  });
  it('removes a workflow only after the delete request succeeds', async () => {
    let resolve: () => void;
    vi.mocked(api.deleteWorkflow).mockImplementation(() => new Promise((done) => { resolve = done; }));
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '删除 后端真实流水线' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(screen.getByText(workflow.name, { selector: 'button' })).toBeInTheDocument();
    await act(async () => resolve!());
    expect(screen.queryByText(workflow.name, { selector: 'button' })).not.toBeInTheDocument();
  });
  it('locks an unknown create until a successful list read and explicit acknowledgement', async () => {
    vi.mocked(api.createWorkflow).mockRejectedValue(new OperationOutcomeUnknownError());
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '创建流水线' }));
    fireEvent.click(screen.getByRole('button', { name: '提交真实流程' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('结果尚未确认');
    fireEvent.click(screen.getByRole('button', { name: '提交真实流程' }));
    expect(api.createWorkflow).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '创建流水线' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '我已核对，继续操作' })).not.toBeInTheDocument();
    let resolve: (items: typeof workflow[]) => void;
    vi.mocked(api.listWorkflows).mockImplementation(() => new Promise((done) => { resolve = done; }));
    fireEvent.click(screen.getByRole('button', { name: '核对列表' }));
    expect(screen.queryByRole('button', { name: '我已核对，继续操作' })).not.toBeInTheDocument();
    await act(async () => resolve!([workflow]));
    fireEvent.click(await screen.findByRole('button', { name: '我已核对，继续操作' }));
    expect(screen.getByRole('button', { name: '创建流水线' })).toBeEnabled();
    expect(api.createWorkflow).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });
  it('keeps an unknown execute locked when verification fails and offers history', async () => {
    vi.mocked(api.executeWorkflow).mockRejectedValue(new OperationOutcomeUnknownError());
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '执行 后端真实流水线' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('结果尚未确认');
    expect(screen.getByRole('button', { name: '执行 后端真实流水线' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '执行历史 后端真实流水线' })).toBeEnabled();
    vi.mocked(api.listWorkflows).mockRejectedValue(new Error('核对失败'));
    fireEvent.click(screen.getByRole('button', { name: '核对列表' }));
    await screen.findByText('加载流水线失败：核对失败');
    expect(screen.queryByRole('button', { name: '我已核对，继续操作' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看执行历史' }));
    expect(navigate).toHaveBeenCalledWith('/workflows/server-uuid/history');
    expect(api.executeWorkflow).toHaveBeenCalledTimes(1);
  });
  it('does not remove an unknown delete or allow the same delete to be resent', async () => {
    vi.mocked(api.deleteWorkflow).mockRejectedValue(new OperationOutcomeUnknownError());
    mount(<WorkflowListPage />);
    await screen.findByRole('button', { name: workflow.name });
    fireEvent.click(screen.getByRole('button', { name: '删除 后端真实流水线' }));
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    expect(await screen.findByRole('status')).toHaveTextContent('结果尚未确认');
    expect(screen.getByRole('button', { name: '确认删除' })).toBeDisabled();
    expect(screen.getByText(workflow.name, { selector: 'button' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('button', { name: '删除 后端真实流水线' })).toBeDisabled();
    expect(api.deleteWorkflow).toHaveBeenCalledTimes(1);
  });
  it('aborts an unfinished read on unmount', () => {
    vi.mocked(api.listWorkflows).mockImplementation(() => new Promise(() => undefined));
    const page = mount(<WorkflowListPage />);
    const options = vi.mocked(api.listWorkflows).mock.calls[0][0];
    page.unmount();
    expect(options?.signal?.aborted).toBe(true);
  });
});
describe('live history', () => {
  it('renders actual executions and links to their selected ID', async () => {
    mount(<WorkflowHistory />, '/workflows/server-uuid/history', '/workflows/:id/history');
    expect(await screen.findByText('workflow-server-run')).toBeInTheDocument();
    expect(screen.queryByText('张三')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(navigate).toHaveBeenCalledWith('/workflows/server-uuid/monitor?execution=workflow-server-run');
  });
});
describe('live monitor', () => {
  it('requires a real execution ID instead of demo progress', async () => {
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor', '/workflows/:id/monitor');
    expect(await screen.findByRole('alert')).toHaveTextContent('执行记录');
    expect(api.getWorkflowExecution).not.toHaveBeenCalled();
    expect(screen.queryByText('exec-20240115-001')).not.toBeInTheDocument();
  });
  it('loads the selected execution stages and server logs', async () => {
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    expect(await screen.findByText('实际执行阶段')).toBeInTheDocument();
    expect(await screen.findByText('服务器执行日志')).toBeInTheDocument();
    expect(api.getWorkflowExecution).toHaveBeenCalledWith('workflow-server-run', expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
  it('stops polling at a terminal state', async () => {
    vi.useFakeTimers();
    vi.mocked(api.getWorkflowExecution).mockResolvedValueOnce(execution).mockResolvedValue({ ...execution, status: 'success', phase: 'Succeeded' });
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(api.getWorkflowExecution).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(api.getWorkflowExecution).toHaveBeenCalledTimes(2);
  });
  it('aborts reads and clears its timer on unmount', async () => {
    vi.useFakeTimers();
    const page = mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const options = vi.mocked(api.getWorkflowExecution).mock.calls[0][1];
    page.unmount();
    expect(options?.signal?.aborted).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(api.getWorkflowExecution).toHaveBeenCalledTimes(1);
  });
  it('pauses automatic polling for an unknown phase', async () => {
    vi.useFakeTimers();
    vi.mocked(api.getWorkflowExecution).mockResolvedValue({ ...execution, status: 'unknown', phase: 'UnexpectedPhase' });
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(api.getWorkflowExecution).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('自动刷新已暂停');
    expect(screen.queryByText('成功')).not.toBeInTheDocument();
  });
  it('shows log failure while retaining the real execution status', async () => {
    vi.mocked(api.getWorkflowLogs).mockRejectedValue(new Error('日志暂不可用'));
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    expect(await screen.findByRole('alert')).toHaveTextContent('日志暂不可用');
    expect(screen.getByText('实际执行阶段')).toBeInTheDocument();
    expect(screen.getByText('运行中')).toBeInTheDocument();
  });
  it('submits one cancellation and waits for the actual cancelled status', async () => {
    let resolve: () => void;
    vi.mocked(api.cancelWorkflowExecution).mockImplementation(() => new Promise((done) => { resolve = done; }));
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    await screen.findByText('实际执行阶段');
    const button = screen.getByRole('button', { name: '取消执行' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.cancelWorkflowExecution).toHaveBeenCalledTimes(1);
    vi.mocked(api.getWorkflowExecution).mockResolvedValue({ ...execution, status: 'cancelled', phase: 'Cancelled' });
    await act(async () => resolve!());
    expect(await screen.findByText('已取消')).toBeInTheDocument();
  });
  it('offers retry after a failed execution read', async () => {
    vi.mocked(api.getWorkflowExecution).mockRejectedValueOnce(new Error('执行记录暂不可用')).mockResolvedValue(execution);
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    expect(await screen.findByRole('alert')).toHaveTextContent('执行记录暂不可用');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByText('实际执行阶段')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  it('prepares the complete log contents and filename on a mounted download link', async () => {
    const logs = '服务器执行日志\n第二行：实际任务已结束\n';
    vi.mocked(api.getWorkflowLogs).mockResolvedValue(logs);
    const create = vi.fn((_blob: Blob) => 'blob:test-logs');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
    const clickedLinks: HTMLAnchorElement[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedLinks.push(this);
      expect(this.isConnected).toBe(true);
      expect(this.hidden).toBe(true);
      expect(this.href).toBe('blob:test-logs');
      expect(this.download).toBe('workflow-server-run.log');
    });
    const page = mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    try {
      await screen.findByText(/第二行：实际任务已结束/);
      fireEvent.click(screen.getByRole('button', { name: '下载日志' }));
      expect(create).toHaveBeenCalledTimes(1);
      const blob = create.mock.calls[0][0];
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe('text/plain;charset=utf-8');
      const text = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(blob);
      });
      expect(text).toBe(logs);
      expect(click).toHaveBeenCalledTimes(1);
      expect(clickedLinks[0]?.isConnected).toBe(false);
      expect(revoke).not.toHaveBeenCalled();
      page.unmount();
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:test-logs');
    } finally {
      page.unmount();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('defers releasing a log URL and does not release it twice after expiry', async () => {
    vi.useFakeTimers();
    const create = vi.fn((_blob: Blob) => 'blob:deferred-log');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const page = mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      fireEvent.click(screen.getByRole('button', { name: '下载日志' }));
      expect(revoke).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(59_999); });
      expect(revoke).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:deferred-log');
      page.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(revoke).toHaveBeenCalledTimes(1);
    } finally {
      page.unmount();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('releases every pending log URL and its cleanup timer when leaving the page', async () => {
    vi.useFakeTimers();
    const create = vi.fn((_blob: Blob) => 'blob:first-log').mockReturnValueOnce('blob:first-log').mockReturnValueOnce('blob:second-log');
    const revoke = vi.fn();
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: create, revokeObjectURL: revoke }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const page = mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    try {
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      fireEvent.click(screen.getByRole('button', { name: '下载日志' }));
      fireEvent.click(screen.getByRole('button', { name: '下载日志' }));
      expect(click).toHaveBeenCalledTimes(2);
      expect(revoke).not.toHaveBeenCalled();
      page.unmount();
      expect(revoke.mock.calls).toEqual([['blob:first-log'], ['blob:second-log']]);
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(revoke).toHaveBeenCalledTimes(2);
    } finally {
      page.unmount();
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('aborts an old cancellation and resets controls when selecting another run', async () => {
    vi.mocked(api.getWorkflowExecution).mockImplementation(async (runId) => ({ ...execution, id: runId }));
    vi.mocked(api.cancelWorkflowExecution).mockImplementation(() => new Promise(() => undefined));
    const router = createMemoryRouter([{ path: '/workflows/:id/monitor', element: <WorkflowMonitor /> }], { initialEntries: ['/workflows/server-uuid/monitor?execution=first-run'] });
    render(<RouterProvider router={router} />);
    await screen.findByText('实际执行阶段');
    fireEvent.click(screen.getByRole('button', { name: '取消执行' }));
    const options = vi.mocked(api.cancelWorkflowExecution).mock.calls[0][1];
    await act(async () => { await router.navigate('/workflows/server-uuid/monitor?execution=second-run'); });
    await screen.findByText('执行ID: second-run');
    expect(options?.signal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: '取消执行' })).toBeEnabled();
  });
  it('keeps polling an unknown cancel result without another cancel POST', async () => {
    vi.useFakeTimers();
    vi.mocked(api.cancelWorkflowExecution).mockRejectedValue(new OperationOutcomeUnknownError());
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    fireEvent.click(screen.getByRole('button', { name: '取消执行' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(api.cancelWorkflowExecution).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '正在取消…' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('结果未确认');
    vi.mocked(api.getWorkflowExecution).mockResolvedValue({ ...execution, status: 'cancelled', phase: 'Cancelled' });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText('已取消')).toBeInTheDocument();
    expect(api.cancelWorkflowExecution).toHaveBeenCalledTimes(1);
  });
  it('rejects an execution belonging to another workflow', async () => {
    vi.mocked(api.getWorkflowExecution).mockResolvedValue({ ...execution, workflowId: 'other-workflow' });
    mount(<WorkflowMonitor />, '/workflows/server-uuid/monitor?execution=workflow-server-run', '/workflows/:id/monitor');
    expect(await screen.findByRole('alert')).toHaveTextContent('不属于');
    expect(api.getWorkflowLogs).not.toHaveBeenCalled();
  });
});
