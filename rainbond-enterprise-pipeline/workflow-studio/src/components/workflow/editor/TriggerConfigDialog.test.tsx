import { Children, isValidElement, type ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TriggerConfigDialog } from './TriggerConfigDialog';
import type { WorkflowTrigger } from '@/types/workflow';

const { loadTemplates, PartialTemplateCatalogError } = vi.hoisted(() => ({ loadTemplates: vi.fn(), PartialTemplateCatalogError: class extends Error { constructor(message: string, public availableTemplates: unknown[]) { super(message); } } }));
vi.mock('@/lib/pipeline-metadata', () => ({ loadTemplates, PartialTemplateCatalogError }));
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, onValueChange }: { children: ReactNode; value: string; onValueChange: (value: string) => void }) => {
    const parts = Children.toArray(children).filter(isValidElement) as React.ReactElement<{ 'aria-label'?: string; children?: ReactNode }>[];
    const trigger = parts.find(part => part.props['aria-label']);
    const options = parts.flatMap(part => Children.toArray(part.props.children)).filter(isValidElement) as React.ReactElement<{ value?: string; children?: ReactNode }>[];
    return <select aria-label={trigger?.props['aria-label']} value={value} onChange={event => onValueChange(event.target.value)}><option value="">请选择</option>{options.filter(part => part.props.value).map(part => <option key={part.props.value} value={part.props.value}>{part.props.children}</option>)}</select>;
  }, SelectTrigger: () => null, SelectValue: () => null, SelectContent: () => null, SelectItem: () => null,
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const trigger = (cron: string, enabled = true): WorkflowTrigger => ({ id: 'schedule-real', type: 'schedule', name: '定时', enabled, config: { cron } });

describe('schedule trigger format compatibility', () => {
  it.each(['*/5 * * * *', '0 */5 * * * *'])('preserves supported cron format %s', (cron) => {
    const save = vi.fn();
    render(<TriggerConfigDialog open trigger={trigger(cron)} onOpenChange={vi.fn()} onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ config: { cron } }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });


  it('restores the original template selector with real source identity and retains unknown trigger fields', async () => {
    loadTemplates.mockResolvedValue([{ id: 'real-template', key: 'cloud:enterprise:real-template', name: '真实模版', defaultAppName: '实际应用', installFromCloud: true, marketName: 'enterprise', versions: [] }]);
    const save = vi.fn();
    render(<TriggerConfigDialog open trigger={{ id: 'version-trigger', type: 'template_version', enabled: true, name: '模版版本', config: { untouched: true } }} onOpenChange={vi.fn()} onSave={save} />);
    await screen.findByRole('option', { name: '真实模版' });
    expect(screen.queryByLabelText('应用模板 ID')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: '选择模版' }), { target: { value: 'cloud:enterprise:real-template' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ config: { untouched: true, templateId: 'real-template', templateName: '真实模版', market_name: 'enterprise', install_from_cloud: true } }));
  });

  it('retains saved template choice when the catalog read fails', async () => {
    loadTemplates.mockRejectedValue(new Error('模版列表暂时不可用'));
    const save = vi.fn();
    render(<TriggerConfigDialog open trigger={{ id: 'version-trigger', type: 'template_version', enabled: true, name: '模版版本', config: { templateId: 'saved-id', templateName: '已有模版' } }} onOpenChange={vi.fn()} onSave={save} />);
    await screen.findByRole('alert');
    expect(screen.getByRole('option', { name: '已有模版' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ config: { templateId: 'saved-id', templateName: '已有模版' } }));
  });

  it('blocks clearly incomplete enabled schedules but allows an empty disabled draft', () => {
    const save = vi.fn();
    const view = render(<TriggerConfigDialog open trigger={trigger('* * * *')} onOpenChange={vi.fn()} onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    view.rerender(<TriggerConfigDialog open trigger={trigger('', false)} onOpenChange={vi.fn()} onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });

  it('shows loading state initially and lets users pick streamed local templates before cloud loading finishes', async () => {
    let emitProgress: ((items: unknown[]) => void) | undefined;
    loadTemplates.mockImplementation((opts?: { onProgress?: (items: unknown[]) => void }) => {
      emitProgress = opts?.onProgress;
      return new Promise(() => {});
    });
    const save = vi.fn();
    render(
      <TriggerConfigDialog
        open
        trigger={{ id: 'version-trigger', type: 'template_version', enabled: true, name: '模版新版本', config: {} }}
        onOpenChange={vi.fn()}
        onSave={save}
      />,
    );

    expect(screen.getByText('正在加载应用模版…')).toBeInTheDocument();

    await act(async () => {
      emitProgress?.([
        { id: 'demo-id', key: 'local:demo-id', name: 'demo', defaultAppName: 'demo', installFromCloud: false, versions: ['1.0.0'] },
      ]);
    });

    expect(await screen.findByRole('option', { name: 'demo' })).toBeInTheDocument();
    expect(screen.getByText('本地模版已就绪，正在同步云端市场模版…')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: '选择模版' }), { target: { value: 'local:demo-id' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        config: expect.objectContaining({
          templateId: 'demo-id',
          templateName: 'demo',
          install_from_cloud: false,
        }),
      }),
    );
  });
});
