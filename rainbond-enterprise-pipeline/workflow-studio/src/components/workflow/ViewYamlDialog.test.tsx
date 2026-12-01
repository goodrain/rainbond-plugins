import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workflow } from '@/types/workflow';
import { ViewYamlDialog } from './ViewYamlDialog';

const api = vi.hoisted(() => ({ exportWorkflowYaml: vi.fn() }));
vi.mock('@/lib/pipeline-api', () => api);
const workflow = { id: 'actual-template', name: '真实模板' } as Workflow;
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe('saved YAML export', () => {
  it('shows backend YAML rather than recreating it from incomplete list data', async () => {
    const yaml = 'name: 实际后端模板\nstages:\n  - name: 服务端保存的阶段';
    api.exportWorkflowYaml.mockResolvedValue(yaml);
    render(<ViewYamlDialog open workflow={workflow} onOpenChange={vi.fn()} />);
    expect(await screen.findByText(/服务端保存的阶段/)).toHaveTextContent('服务端保存的阶段');
    expect(api.exportWorkflowYaml.mock.calls[0][0]).toBe('actual-template');
  });

  it('does not show stale YAML after the selected workflow changes', async () => {
    let resolveOld: (value: string) => void;
    api.exportWorkflowYaml.mockImplementation((id: string) => id === 'actual-template'
      ? new Promise<string>((resolve) => { resolveOld = resolve; }) : Promise.resolve('name: 新选择的模板'));
    const view = render(<ViewYamlDialog open workflow={workflow} onOpenChange={vi.fn()} />);
    view.rerender(<ViewYamlDialog open workflow={{ ...workflow, id: 'other', name: '另一个' }} onOpenChange={vi.fn()} />);
    await screen.findByText('name: 新选择的模板');
    await act(async () => resolveOld!('name: 旧模板'));
    expect(screen.queryByText('name: 旧模板')).not.toBeInTheDocument();
  });

  it('keeps failures visible and retries the real export', async () => {
    api.exportWorkflowYaml.mockRejectedValueOnce(new Error('导出失败')).mockResolvedValue('name: 重试成功');
    render(<ViewYamlDialog open workflow={workflow} onOpenChange={vi.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('导出失败');
    expect(screen.getByRole('button', { name: '复制' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByText('name: 重试成功');
  });
});
