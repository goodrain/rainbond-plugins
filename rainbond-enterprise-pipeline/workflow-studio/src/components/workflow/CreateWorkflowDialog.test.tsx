import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateWorkflowDialog } from './CreateWorkflowDialog';
import { OperationOutcomeUnknownError } from '@/lib/plugin-request';

afterEach(cleanup);

describe('create workflow submission', () => {
  it('waits for the API and retains input on failure instead of closing with false success', async () => {
    let rejectSubmission: (error: Error) => void;
    const submit = vi.fn(() => new Promise<void>((_, reject) => { rejectSubmission = reject; }));
    const close = vi.fn();
    render(<CreateWorkflowDialog open onOpenChange={close} onSubmit={submit} onSubmitYaml={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/流水线名称/), { target: { value: '保留输入' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /创建中/ })).toBeDisabled();
    await act(async () => rejectSubmission!(new Error('服务器拒绝创建')));
    expect(screen.getByRole('alert')).toHaveTextContent('服务器拒绝创建');
    expect(screen.getByDisplayValue('保留输入')).toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });

  it('closes only after the API has accepted a successful creation', async () => {
    let resolveSubmission: () => void;
    const submit = vi.fn(() => new Promise<void>((resolve) => { resolveSubmission = resolve; }));
    const close = vi.fn();
    render(<CreateWorkflowDialog open onOpenChange={close} onSubmit={submit} onSubmitYaml={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/流水线名称/), { target: { value: '真实创建' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(close).not.toHaveBeenCalled();
    await act(async () => resolveSubmission!());
    expect(close).toHaveBeenCalledWith(false);
  });

  it('locks an unknown create outcome and keeps the form available for server-side reconciliation', async () => {
    const submit = vi.fn().mockRejectedValue(new OperationOutcomeUnknownError());
    const close = vi.fn();
    const verify = vi.fn();
    const view = render(<CreateWorkflowDialog open onOpenChange={close} onVerifyUnknown={verify} onSubmit={submit} onSubmitYaml={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/流水线名称/), { target: { value: '不能重复创建' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled();
    expect(screen.getByDisplayValue('不能重复创建')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看服务端列表' }));
    expect(close).toHaveBeenCalledWith(false);
    expect(verify).toHaveBeenCalledTimes(1);
    view.rerender(<CreateWorkflowDialog open onOpenChange={close} onVerifyUnknown={verify} onSubmit={submit} onSubmitYaml={vi.fn()} />);
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('does not repeat an import whose server result is unknown', async () => {
    const submit = vi.fn();
    const importYaml = vi.fn().mockRejectedValue(new OperationOutcomeUnknownError());
    render(<CreateWorkflowDialog open onOpenChange={vi.fn()} onSubmit={submit} onSubmitYaml={importYaml} />);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'YAML 创建' }), { button: 0, ctrlKey: false });
    const yaml = 'name: 真实导入\nstages: []\ntriggers: []';
    fireEvent.change(await screen.findByLabelText(/YAML 配置/), { target: { value: yaml } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    await screen.findByRole('alert');
    expect(screen.getByLabelText(/YAML 配置/)).toHaveValue(yaml);
    expect(screen.getByRole('button', { name: '创建' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(importYaml).toHaveBeenCalledExactlyOnceWith(yaml);
    expect(submit).not.toHaveBeenCalled();
  });
});
