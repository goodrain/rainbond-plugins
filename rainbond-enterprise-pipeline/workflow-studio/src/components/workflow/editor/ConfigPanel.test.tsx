import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigPanel } from './ConfigPanel';
import type { WorkflowNode } from '@/types/workflow';

afterEach(cleanup);
const node: WorkflowNode = { id: 'task-real', type: 'deploy', name: '部署真实应用', position: { x: 0, y: 0 }, config: { team_id: 'real-team', template_id: 'real-template', custom_flag: true } };

describe('task parameters', () => {
  it('edits real backend identifiers while preserving unknown task fields', () => {
    const update = vi.fn();
    render(<ConfigPanel node={node} onClose={vi.fn()} onUpdate={update} />);
    expect(screen.getByDisplayValue('real-team')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('应用模板 ID'), { target: { value: 'new-template' } });
    expect(update).toHaveBeenCalledWith('task-real', { ...node.config, template_id: 'new-template' });
    expect(screen.queryByText('微服务应用模版')).not.toBeInTheDocument();
  });

  it('writes actual nested notification content without losing existing provider fields', () => {
    const update = vi.fn();
    render(<ConfigPanel node={{ ...node, type: 'notification', config: { channel: 'lark', lark: { receive_id: 'real-user', content: 'old', uuid: 'preserve-id' } } }} onClose={vi.fn()} onUpdate={update} />);
    fireEvent.change(screen.getByLabelText('通知内容'), { target: { value: 'actual content' } });
    expect(update).toHaveBeenCalledWith('task-real', { channel: 'lark', lark: { receive_id: 'real-user', content: 'actual content', uuid: 'preserve-id' } });
  });

  it('keeps an existing unsupported channel visible but offers only implemented notification sending', () => {
    const update = vi.fn();
    render(<ConfigPanel node={{ ...node, type: 'notification', config: { channel: 'dingtalk', dingtalk: { content: '已有内容' } } }} onClose={vi.fn()} onUpdate={update} />);
    expect(screen.getByRole('alert')).toHaveTextContent('当前通知渠道尚不支持发送');
    expect(screen.getByLabelText('通知渠道')).toHaveValue('dingtalk');
    expect(screen.queryByRole('option', { name: '企业微信' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('通知渠道'), { target: { value: 'lark' } });
    expect(update).toHaveBeenCalledWith('task-real', { channel: 'lark', dingtalk: { content: '已有内容' } });
  });

  it('shows legacy flat Lark settings and keeps recipients when editing the message', () => {
    const update = vi.fn();
    render(<ConfigPanel node={{ ...node, type: 'notification', config: { channel: 'lark', receive_id: 'legacy-recipient', msg_type: 'text', content: '旧消息' } }} onClose={vi.fn()} onUpdate={update} />);
    expect(screen.getByLabelText('接收人或群 ID')).toHaveValue('legacy-recipient');
    fireEvent.change(screen.getByLabelText('通知内容'), { target: { value: '新消息' } });
    expect(update).toHaveBeenCalledWith('task-real', expect.objectContaining({ lark: { receive_id: 'legacy-recipient', msg_type: 'text', content: '新消息' } }));
  });

  it('keeps a legacy taskName config field separate from the actual task name', () => {
    const update = vi.fn();
    const rename = vi.fn();
    const config = { ...node.config, taskName: '旧的额外参数' };
    render(<ConfigPanel node={{ ...node, config }} onClose={vi.fn()} onUpdate={update} onRename={rename} />);
    expect(screen.getByLabelText('任务名称')).toHaveValue(node.name);
    fireEvent.change(screen.getByLabelText('团队 ID'), { target: { value: 'another-team' } });
    expect(update).toHaveBeenCalledWith(node.id, { ...config, team_id: 'another-team' });
    expect(rename).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('任务名称'), { target: { value: '新的任务名称' } });
    expect(rename).toHaveBeenCalledWith(node.id, '新的任务名称');
    expect(update).toHaveBeenCalledTimes(1);
  });
});
