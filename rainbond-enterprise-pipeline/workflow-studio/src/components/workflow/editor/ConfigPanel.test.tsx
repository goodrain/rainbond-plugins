import { Children, isValidElement, useState, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigPanel } from './ConfigPanel';
import type { WorkflowConfig, WorkflowNode, WorkflowTask } from '@/types/workflow';

const metadata = vi.hoisted(() => ({ loadTeams: vi.fn(), loadTemplates: vi.fn(), loadApplications: vi.fn(), loadDomains: vi.fn(), loadApprovers: vi.fn(), PartialTemplateCatalogError: class extends Error { constructor(message: string, public availableTemplates: unknown[]) { super(message); } } }));
vi.mock('@/lib/pipeline-metadata', () => metadata);
vi.mock('@/lib/plugin-request', () => ({ getPluginRuntime: () => ({ regionName: 'rainbond' }) }));
// Exercise the original controls' data flow; their portal rendering is checked in the browser.
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, onValueChange, disabled }: { children: ReactNode; value: string; onValueChange: (value: string) => void; disabled?: boolean }) => {
    const elements = Children.toArray(children).filter(isValidElement) as React.ReactElement<{ 'aria-label'?: string; children?: ReactNode }>[];
    const trigger = elements.find(item => item.props['aria-label']);
    const options = elements.flatMap(item => Children.toArray(item.props.children)).filter(isValidElement) as React.ReactElement<{ value?: string; disabled?: boolean; children?: ReactNode }>[];
    return <select aria-label={trigger?.props['aria-label']} value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)}><option value="">请选择</option>{options.filter(item => item.props.value).map(item => <option key={item.props.value} value={item.props.value} disabled={item.props.disabled}>{item.props.children}</option>)}</select>;
  },
  SelectTrigger: () => null, SelectValue: () => null, SelectContent: () => null, SelectItem: () => null,
}));

const teams = [{ id: 'team-real', name: '真实团队', teamName: 'real-team', regions: [{ id: 'region-real', name: '默认集群', regionName: 'rainbond' }] }];
const templates = [
  { id: 'template-real', key: 'local:template-real', name: '真实应用模版', defaultAppName: '真实应用', installFromCloud: false, versions: ['1.0'] },
  { id: 'template-cloud', key: 'cloud:enterprise:template-cloud', name: '云端应用模版', defaultAppName: '云端应用', installFromCloud: true, marketName: 'enterprise', versions: ['2.0'] },
];
const base: WorkflowNode = { id: 'task-real', type: 'deploy', name: '部署', position: { x: 0, y: 0 }, config: { custom_flag: true } };
let update = vi.fn();
function Harness({ value = base, tasks = [] }: { value?: WorkflowNode; tasks?: WorkflowTask[] }) {
  const [node, setNode] = useState(value);
  return <ConfigPanel node={node} allTasks={tasks} onClose={vi.fn()} onUpdate={(id, config) => { update(id, config); setNode(previous => ({ ...previous, config })); }} onRename={(_id, name) => setNode(previous => ({ ...previous, name }))} />;
}
beforeEach(() => {
  update = vi.fn();
  metadata.loadTeams.mockResolvedValue(teams);
  metadata.loadTemplates.mockResolvedValue(templates);
  metadata.loadApplications.mockResolvedValue([{ id: '12', name: '实际应用', teamId: 'team-real', regionName: 'rainbond' }]);
  metadata.loadDomains.mockResolvedValue([{ id: 'app.example.test', name: 'app.example.test' }]);
  metadata.loadApprovers.mockResolvedValue([{ id: 'lark-user', name: '真实审批人' }, { id: 'lark-user-2', name: '另一审批人' }]);
});
afterEach(async () => { await act(async () => {}); cleanup(); vi.clearAllMocks(); });

async function choose(label: string, value: string, option: string) {
  await screen.findByRole('option', { name: option });
  fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value } });
}

describe('original task configuration controls', () => {
  it('restores template and team choices, automatic app naming, and regeneration', async () => {
    render(<Harness />);
    expect(screen.queryByLabelText('团队 ID')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('应用模板 ID')).not.toBeInTheDocument();
    await choose('应用模版', 'local:template-real', '真实应用模版');
    expect((screen.getByRole('textbox', { name: '应用名称' }) as HTMLInputElement).value).toContain('真实应用-');
    await choose('团队', 'team-real', '真实团队');
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ custom_flag: true, template_id: 'template-real', install_from_cloud: false, team_id: 'team-real', region_name: 'rainbond' }));
    fireEvent.change(screen.getByRole('textbox', { name: '应用名称' }), { target: { value: '用户应用名称' } });
    await choose('应用模版', 'cloud:enterprise:template-cloud', '云端应用模版');
    expect(screen.getByRole('textbox', { name: '应用名称' })).toHaveValue('用户应用名称');
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    expect(screen.getByRole('textbox', { name: '应用名称' }).getAttribute('value')).toContain('云端应用-');
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ template_id: 'template-cloud', market_name: 'enterprise', install_from_cloud: true }));
  });


  it('resets manual name editing when a different task is selected', async () => {
    const view = render(<ConfigPanel node={base} onClose={vi.fn()} onUpdate={update} />);
    await choose('应用模版', 'local:template-real', '真实应用模版');
    view.rerender(<ConfigPanel node={{ ...base, config: { template_id: 'template-real', app_name: '已有应用' } }} onClose={vi.fn()} onUpdate={update} />);
    fireEvent.change(screen.getByRole('textbox', { name: '应用名称' }), { target: { value: '手工名称' } });
    view.rerender(<ConfigPanel node={{ ...base, id: 'another-task', config: {} }} onClose={vi.fn()} onUpdate={update} />);
    await choose('应用模版', 'cloud:enterprise:template-cloud', '云端应用模版');
    expect(update).toHaveBeenLastCalledWith('another-task', expect.objectContaining({ app_name: expect.stringContaining('云端应用-') }));
  });

  it('loads real applications and domains for first canary tasks and keeps the percentage controls', async () => {
    render(<Harness value={{ ...base, type: 'canary', config: { team_id: 'team-real', taskType: 'first', gray_ratio: 20 } }} />);
    await choose('应用', '12', '实际应用');
    await choose('域名', 'app.example.test', 'app.example.test');
    await choose('应用模版', 'local:template-real', '真实应用模版');
    fireEvent.click(screen.getByRole('button', { name: '增加灰度比例' }));
    expect(screen.getByLabelText('灰度百分比')).toHaveValue(30);
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ app_id: 12, domain_name: 'app.example.test', template_id: 'template-real', gray_ratio: 30 }));
    expect(metadata.loadApplications).toHaveBeenCalledWith('real-team', 'rainbond', expect.any(Object));
    expect(metadata.loadDomains).toHaveBeenCalledWith('real-team', 'rainbond', '12', expect.any(Object));
  });

  it('restores follow-up and rollback task choices and inherits actual execution target fields atomically', async () => {
    const first: WorkflowTask = { id: 'first-canary', type: 'canary', name: '首次灰度', config: { taskType: 'first', team_id: 'team-real', region_name: 'rainbond', app_id: 12, template_id: 'template-real', domain_name: 'app.example.test' } };
    const view = render(<Harness key="follow" value={{ ...base, type: 'canary', config: { taskType: 'subsequent', gray_ratio: 60 } }} tasks={[first]} />);
    await choose('选择首个灰度任务', first.id, first.name);
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ referenceTaskId: first.id, referenceTaskName: first.name, app_id: 12, domain_name: 'app.example.test', taskType: 'subsequent', gray_ratio: 60 }));
    view.rerender(<Harness key="rollback" value={{ ...base, type: 'canary-rollback' }} tasks={[first]} />);
    await choose('选择要回滚的灰度任务', first.id, first.name);
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ referenceTaskId: first.id, referenceTaskName: first.name, team_id: 'team-real', app_id: 12, template_id: 'template-real' }));
  });

  it('keeps original approval checkboxes and required-count control with real identity data', async () => {
    render(<Harness value={{ ...base, type: 'approval', config: { channel: 'feishu', approval_description: '真实审批', timeout: 3600 } }} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: '真实审批人' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '另一审批人' }));
    expect(screen.getByText('已选择 2 人')).toBeInTheDocument();
    expect(screen.getByText('通过所需人数')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: '通过所需人数' })).toBeDisabled();
    expect(screen.queryByText('张三')).not.toBeInTheDocument();
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ approvers: ['lark-user', 'lark-user-2'], timeout: 3600 }));
  });

  it('keeps text notification inputs and maps them to Lark without exposing JSON or changing task names', async () => {
    const config = { channel: 'lark', taskName: '旧扩展字段', lark: { receive_id: 'previous-recipient', msg_type: 'text', content: '{"text":"旧消息"}', uuid: 'keep-id' }, custom_flag: true };
    render(<Harness value={{ ...base, type: 'notification', config }} />);
    expect(screen.getByLabelText('通知内容')).toHaveValue('旧消息');
    fireEvent.change(screen.getByLabelText('通知内容'), { target: { value: '新的普通文本' } });
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ taskName: '旧扩展字段', custom_flag: true, lark: expect.objectContaining({ content: '{"text":"新的普通文本"}', uuid: 'keep-id', receive_ids: ['previous-recipient'] }) }));
    expect(screen.getByLabelText('任务名称')).toHaveValue(base.name);
    fireEvent.change(screen.getByLabelText('接收人'), { target: { value: 'recipient-1,recipient-2' } });
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ lark: expect.objectContaining({ receive_ids: ['recipient-1', 'recipient-2'] }) }));
  });

  it('preserves existing complex notification payloads instead of converting them into plain text', () => {
    const content = '{"elements":[{"tag":"div"}]}';
    render(<Harness value={{ ...base, type: 'notification', config: { channel: 'lark', lark: { msg_type: 'interactive', content, receive_id: 'user' } } }} />);
    expect(screen.getByLabelText('通知内容')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('接收人'), { target: { value: 'another-user' } });
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ lark: expect.objectContaining({ msg_type: 'interactive', content }) }));
  });


  it('keeps locally loaded choices usable while explaining a failed cloud source', async () => {
    metadata.loadTemplates.mockRejectedValue(new metadata.PartialTemplateCatalogError('云端来源读取失败', [templates[0]]));
    render(<Harness />);
    await screen.findByRole('alert');
    await choose('应用模版', 'local:template-real', '真实应用模版');
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ template_id: 'template-real', install_from_cloud: false }));
    expect(screen.getByRole('alert')).toHaveTextContent('云端来源读取失败');
  });

  it('does not replace saved choices or other parameters when metadata cannot be loaded', async () => {
    metadata.loadTemplates.mockRejectedValue(new Error('当前无法读取应用模版'));
    render(<Harness value={{ ...base, config: { team_id: 'saved-team', template_id: 'saved-template', app_name: '已有应用', custom_flag: true } }} />);
    await screen.findByRole('alert');
    expect(screen.getByRole('option', { name: '已保存的应用模版' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: '应用名称' }), { target: { value: '调整名称' } });
    expect(update).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ team_id: 'saved-team', template_id: 'saved-template', custom_flag: true, app_name: '调整名称' }));
  });

  it('shows loading feedback and renders progressive local templates immediately before slow cloud catalog completes', async () => {
    let emitProgress: ((items: typeof templates) => void) | undefined;
    metadata.loadTemplates.mockImplementation((opts?: { onProgress?: (items: typeof templates) => void }) => {
      emitProgress = opts?.onProgress;
      return new Promise(() => {});
    });

    render(<Harness />);
    expect(screen.getByText('正在加载应用模版…')).toBeInTheDocument();
    expect(screen.queryByText('暂无可用的应用模版')).not.toBeInTheDocument();

    await act(async () => {
      emitProgress?.([templates[0]]);
    });

    expect(await screen.findByRole('option', { name: '真实应用模版' })).toBeInTheDocument();
    expect(screen.getByText('本地模版已就绪，正在同步云端市场模版…')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: '应用模版' }), { target: { value: 'local:template-real' } });
    expect(update).toHaveBeenLastCalledWith(
      base.id,
      expect.objectContaining({ template_id: 'template-real', install_from_cloud: false }),
    );
  });
});
