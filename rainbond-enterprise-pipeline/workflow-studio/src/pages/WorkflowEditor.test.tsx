import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workflow } from '@/types/workflow';
import { OperationOutcomeUnknownError } from '@/lib/plugin-request';
import WorkflowEditor from './WorkflowEditor';

const api = vi.hoisted(() => ({ getWorkflow: vi.fn(), saveWorkflow: vi.fn(), executeWorkflow: vi.fn() }));
vi.mock('@/lib/pipeline-api', () => api);
vi.mock('@/lib/pipeline-metadata', () => ({
  PartialTemplateCatalogError: class extends Error {},
  loadTeams: vi.fn(async () => []),
  loadTemplates: vi.fn(async () => [{ id: 'existing-template', key: 'local:existing-template', name: '已有应用模版', defaultAppName: '已有应用', installFromCloud: false, versions: ['1.0'] }]),
  loadApplications: vi.fn(async () => []), loadDomains: vi.fn(async () => []), loadApprovers: vi.fn(async () => []),
}));
vi.mock('@/components/layout/AppLayout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/components/workflow/editor/FlowCanvas', () => ({
  FlowCanvas: ({ onTaskSelect, onAddTrigger }: { onTaskSelect: (stageId: string, taskId: string) => void; onAddTrigger: (type: 'schedule' | 'template_version') => void }) => (
    <div>
      画布
      <button onClick={() => onTaskSelect('s1', 'task-actual')}>选择任务</button>
      <button onClick={() => onAddTrigger('template_version')}>添加模版触发器</button>
    </div>
  ),
}));

const workflow: Workflow = {
  id: 'template-real', name: '真实流水线', description: '保留描述', status: 'pending',
  executionCount: 0, lastExecutedAt: null, createdAt: new Date('2026-12-01'),
  stages: [{ id: 's1', name: '阶段', taskLayout: 'serial', tasks: [] }],
  triggers: [{ id: 't1', type: 'schedule', name: '定时', enabled: false, config: { cron: '0 0 * * *' } }],
};

function mount() {
  return render(<MemoryRouter initialEntries={['/workflows/template-real/edit']}><Link to="/workflows/another/edit">切换流水线</Link><Routes>
    <Route path="/workflows/:id/edit" element={<WorkflowEditor />} />
    <Route path="/workflows/:id/monitor" element={<div>真实执行监控</div>} />
    <Route path="/workflows/:id/history" element={<div>服务端执行历史</div>} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getWorkflow.mockResolvedValue(structuredClone(workflow));
  api.saveWorkflow.mockImplementation(async (value) => value);
  api.executeWorkflow.mockResolvedValue({ id: 'run-real' });
});
afterEach(cleanup);

describe('real workflow editor', () => {
  it('loads an API template and persists edited fields without dropping stages or triggers', async () => {
    mount();
    const name = await screen.findByDisplayValue('真实流水线');
    fireEvent.change(name, { target: { value: '更新后的真实名称' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.saveWorkflow).toHaveBeenCalledTimes(1));
    expect(api.saveWorkflow.mock.calls[0][0]).toMatchObject({
      id: workflow.id, name: '更新后的真实名称', description: workflow.description,
      stages: workflow.stages, triggers: workflow.triggers,
    });
  });

  it('waits for a successful save before executing the real template and blocks duplicate submissions', async () => {
    let completeSave: (value: Workflow) => void;
    api.saveWorkflow.mockImplementation(() => new Promise<Workflow>((resolve) => { completeSave = resolve; }));
    mount();
    fireEvent.change(await screen.findByDisplayValue('真实流水线'), { target: { value: '待保存名称' } });
    const execute = screen.getByRole('button', { name: '执行' });
    fireEvent.click(execute);
    fireEvent.click(execute);
    expect(api.executeWorkflow).not.toHaveBeenCalled();
    expect(api.saveWorkflow).toHaveBeenCalledTimes(1);
    await act(async () => completeSave!({ ...workflow, name: '待保存名称' }));
    await screen.findByText('真实执行监控');
    expect(api.executeWorkflow).toHaveBeenCalledWith('template-real');
    expect(api.executeWorkflow).toHaveBeenCalledTimes(1);
  });

  it('keeps unsaved input and does not execute when saving fails', async () => {
    api.saveWorkflow.mockRejectedValue(new Error('保存失败，请重试'));
    mount();
    fireEvent.change(await screen.findByDisplayValue('真实流水线'), { target: { value: '不能丢失的名称' } });
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    await screen.findByRole('alert');
    expect(screen.getByDisplayValue('不能丢失的名称')).toBeInTheDocument();
    expect(api.executeWorkflow).not.toHaveBeenCalled();
  });

  it('shows a retryable load error without falling back to a sample template', async () => {
    api.getWorkflow.mockRejectedValue(new Error('流水线不存在'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('流水线不存在');
    expect(screen.queryByDisplayValue('生产环境部署')).not.toBeInTheDocument();
    api.getWorkflow.mockResolvedValue(structuredClone(workflow));
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByDisplayValue('真实流水线');
  });

  it('does not let an old load response overwrite another template after navigation', async () => {
    let resolveOldLoad: (value: Workflow) => void;
    api.getWorkflow.mockImplementation((id: string) => id === 'template-real'
      ? new Promise<Workflow>((resolve) => { resolveOldLoad = resolve; })
      : Promise.resolve({ ...workflow, id: 'another', name: '另一条真实流水线' }));
    mount();
    fireEvent.click(screen.getByRole('link', { name: '切换流水线' }));
    await screen.findByDisplayValue('另一条真实流水线');
    await act(async () => resolveOldLoad!(workflow));
    expect(screen.getByDisplayValue('另一条真实流水线')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('真实流水线')).not.toBeInTheDocument();
  });

  it('shows an execution error without navigating to a fabricated run', async () => {
    api.executeWorkflow.mockRejectedValue(new Error('无法创建执行'));
    mount();
    await screen.findByDisplayValue('真实流水线');
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('无法创建执行');
    expect(screen.queryByText('真实执行监控')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '执行' })).not.toBeDisabled();
  });

  it('does not start a queued execution after the editor has been left during saving', async () => {
    let completeSave: (value: Workflow) => void;
    api.saveWorkflow.mockImplementation(() => new Promise<Workflow>((resolve) => { completeSave = resolve; }));
    const view = mount();
    fireEvent.change(await screen.findByDisplayValue('真实流水线'), { target: { value: '保存期间离开' } });
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    view.unmount();
    await act(async () => completeSave!({ ...workflow, name: '保存期间离开' }));
    expect(api.executeWorkflow).not.toHaveBeenCalled();
  });

  it('locks an execution with an unknown outcome and directs the user to actual execution history', async () => {
    api.executeWorkflow.mockRejectedValue(new OperationOutcomeUnknownError());
    mount();
    await screen.findByDisplayValue('真实流水线');
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: '执行' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    expect(api.executeWorkflow).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '查看执行历史' }));
    await screen.findByText('服务端执行历史');
  });

  it('reads back an unconfirmed save without dropping current edits or executing again', async () => {
    api.saveWorkflow.mockRejectedValue(new OperationOutcomeUnknownError());
    mount();
    fireEvent.change(await screen.findByDisplayValue('真实流水线'), { target: { value: '必须保留的编辑' } });
    fireEvent.click(screen.getByRole('button', { name: '执行' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(api.executeWorkflow).not.toHaveBeenCalled();
    api.getWorkflow.mockResolvedValue({ ...workflow, name: '服务端存储名称' });
    fireEvent.click(screen.getByRole('button', { name: '读取已保存版本' }));
    await screen.findByText(/^服务端已保存：服务端存储名称/);
    expect(screen.getByDisplayValue('必须保留的编辑')).toBeInTheDocument();
    expect(api.saveWorkflow).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '已核对，保留当前编辑' }));
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled();
    expect(api.executeWorkflow).not.toHaveBeenCalled();
  });

  it('keeps an unknown save locked if reading the saved version also fails', async () => {
    api.saveWorkflow.mockRejectedValue(new OperationOutcomeUnknownError());
    mount();
    fireEvent.change(await screen.findByDisplayValue('真实流水线'), { target: { value: '保留未确认编辑' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByRole('alert');
    api.getWorkflow.mockRejectedValue(new Error('读取失败'));
    fireEvent.click(screen.getByRole('button', { name: '读取已保存版本' }));
    await screen.findByText('读取失败');
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '执行' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '已核对，保留当前编辑' })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('保留未确认编辑')).toBeInTheDocument();
    expect(api.saveWorkflow).toHaveBeenCalledTimes(1);
  });

  it('does not rename a task from an unrelated legacy config field when editing parameters', async () => {
    api.getWorkflow.mockResolvedValue({ ...workflow, stages: [{ ...workflow.stages[0], tasks: [
      { id: 'task-actual', type: 'deploy', name: '真正的任务名称', config: { taskName: '旧额外字段', team_id: 'actual-team', template_id: 'actual-template' } },
    ] }] });
    mount();
    await screen.findByDisplayValue('真实流水线');
    fireEvent.click(screen.getByRole('button', { name: '选择任务' }));
    expect(screen.getByLabelText('任务名称')).toHaveValue('真正的任务名称');
    fireEvent.change(screen.getByRole('textbox', { name: '应用名称' }), { target: { value: 'updated-app' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.saveWorkflow).toHaveBeenCalledTimes(1));
    expect(api.saveWorkflow.mock.calls[0][0].stages[0].tasks[0]).toMatchObject({
      name: '真正的任务名称', config: { taskName: '旧额外字段', team_id: 'actual-team', template_id: 'actual-template', app_name: 'updated-app' },
    });
    await waitFor(() => expect(screen.queryByLabelText('任务名称')).not.toBeInTheDocument());
  });

  it('opens trigger configuration immediately when adding a trigger and avoids leaving empty draft triggers on cancel', async () => {
    mount();
    await screen.findByDisplayValue('真实流水线');
    fireEvent.click(screen.getByRole('button', { name: '添加模版触发器' }));
    expect(await screen.findByText('配置模版版本触发')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByText('配置模版版本触发')).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(api.saveWorkflow).toHaveBeenCalledTimes(1));
    expect(api.saveWorkflow.mock.calls[0][0].triggers).toEqual(workflow.triggers);
  });

  it('blocks saving an incomplete enabled trigger with a Chinese message and opens its config dialog', async () => {
    api.getWorkflow.mockResolvedValue({
      ...workflow,
      triggers: [{ id: 't-incomplete', type: 'template_version', name: '模版新版本', enabled: true, config: {} }],
    });
    mount();
    await screen.findByDisplayValue('真实流水线');
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(await screen.findByText('请为触发器「模版新版本」选择要监听的应用模版')).toBeInTheDocument();
    expect(await screen.findByText('配置模版版本触发')).toBeInTheDocument();
    expect(api.saveWorkflow).not.toHaveBeenCalled();
  });
});
