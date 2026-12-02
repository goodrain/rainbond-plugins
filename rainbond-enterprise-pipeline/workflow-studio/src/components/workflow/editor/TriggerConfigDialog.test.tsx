import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TriggerConfigDialog } from './TriggerConfigDialog';
import type { WorkflowTrigger } from '@/types/workflow';

afterEach(cleanup);
const trigger = (cron: string, enabled = true): WorkflowTrigger => ({ id: 'schedule-real', type: 'schedule', name: '定时', enabled, config: { cron } });

describe('schedule trigger format compatibility', () => {
  it.each(['*/5 * * * *', '0 */5 * * * *'])('preserves supported cron format %s', (cron) => {
    const save = vi.fn();
    render(<TriggerConfigDialog open trigger={trigger(cron)} onOpenChange={vi.fn()} onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ config: { cron } }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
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
});
