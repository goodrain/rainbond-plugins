import { describe, expect, it } from 'vitest';
import { decodeExecution, decodeWorkflow, encodeWorkflow, isExecutionActive, normalizePhase } from './workflow-codec';

const template = {
  id: 17, uuid: 'template-uuid', name: '真实发布', description: '来自 API',
  createdAt: '2026-12-01T09:00:00Z',
  stages: [{ name: '灰度', taskLayout: 'parallel', tasks: [
    { name: '首次灰度', type: 'grayscale', config: { taskType: 'first', team_id: 'team-id', app_id: 8,
      gray_ratio: 10, extension: { retained: ['value', 2, false] } } },
    { name: '恢复', type: 'rollback', config: { template_id: 'model-id', team_id: 'team-id', app_id: 8 } },
  ] }],
  triggers: [{ type: 'schedule', name: '每日', enabled: false, config: { cron: '0 2 * * *', extension: 'keep' } }],
};

describe('workflow API codec', () => {
  it('uses server UUIDs and preserves native executor configs through an edit round trip', () => {
    const workflow = decodeWorkflow(template);
    expect(workflow.id).toBe('template-uuid');
    expect(workflow.stages[0].tasks.map(task => task.type)).toEqual(['canary', 'canary-rollback']);
    expect(decodeWorkflow(template).stages).toEqual(workflow.stages);
    expect(workflow.createdAt).toEqual(new Date(template.createdAt));
    expect(encodeWorkflow(workflow)).toEqual({
      name: template.name, description: template.description, stages: template.stages, triggers: template.triggers,
    });
  });

  it('accepts empty server templates and never inserts example stages or triggers', () => {
    const workflow = decodeWorkflow({ ...template, stages: null, triggers: null });
    expect(workflow.stages).toEqual([]);
    expect(workflow.triggers).toEqual([]);
    expect(workflow.lastExecutedAt).toBeNull();
    expect(workflow.executionCount).toBe(0);
    expect(decodeWorkflow({ ...template, createdAt: '0001-01-01T00:00:00Z' }).createdAt).toBeNull();
  });

  it.each([
    { ...template, stages: [{ ...template.stages[0], taskLayout: 'unrecognized' }] },
    { ...template, stages: [{ ...template.stages[0], tasks: [{ name: '不可识别', type: 'shell', config: {} }] }] },
    { ...template, stages: [{ ...template.stages[0], tasks: [{ name: '错误配置', type: 'deploy', config: [] }] }] },
    { ...template, uuid: '' },
  ])('rejects malformed or unsupported content instead of dropping it', value => {
    expect(() => decodeWorkflow(value)).toThrow();
  });

  it('rejects duplicate task names that the executor cannot distinguish', () => {
    const workflow = decodeWorkflow(template);
    workflow.stages[0].tasks[1].name = workflow.stages[0].tasks[0].name;
    expect(() => encodeWorkflow(workflow)).toThrow(/任务名称/);
  });

  it('keeps the original gray-task reference selector working after save and reordering', () => {
    const workflow = decodeWorkflow(template);
    const first = workflow.stages[0].tasks[0];
    const follow = { id: 'temporary-follow', name: '后续灰度', type: 'canary' as const,
      config: { referenceTaskId: first.id, referenceTaskName: first.name, taskType: 'subsequent' as const, extension: 'keep' } };
    workflow.stages[0].tasks = [follow, ...workflow.stages[0].tasks];
    const payload = encodeWorkflow(workflow);
    expect(payload.stages[0].tasks[0].config).toMatchObject({ referenceTaskId: 'task-0-1', referenceTaskName: first.name, extension: 'keep' });
    const saved = decodeWorkflow({ ...template, stages: payload.stages });
    expect(saved.stages[0].tasks[0].config.referenceTaskId).toBe(saved.stages[0].tasks[1].id);
  });

  it('does not guess which same-name task a legacy gray reference means', () => {
    const workflow = decodeWorkflow(template);
    const first = workflow.stages[0].tasks[0];
    workflow.stages.push({ id: 'other-stage', name: '另一个阶段', taskLayout: 'serial', tasks: [{ ...first, id: 'duplicate-first' }] });
    workflow.stages[0].tasks.push({ id: 'follow', name: '后续', type: 'canary', config: { referenceTaskName: first.name } });
    expect(() => encodeWorkflow(workflow)).toThrow(/引用/);
  });

  it('does not let a stale reference change an explicitly selected first gray task', () => {
    const workflow = decodeWorkflow(template);
    const source = workflow.stages[0].tasks[0];
    workflow.stages[0].tasks.push({ id: 'new-first', name: '新的首次灰度', type: 'canary',
      config: { taskType: 'first', canaryType: 'first', team_id: 'new-team', app_id: 20,
        referenceTaskId: source.id, referenceTaskName: source.name } });
    const config = encodeWorkflow(workflow).stages[0].tasks[2].config;
    expect(config).toMatchObject({ taskType: 'first', team_id: 'new-team', app_id: 20 });
    expect(config.referenceTaskId).toBeUndefined();
  });

  it('prefers the executor task type when a legacy display alias is stale', () => {
    const workflow = decodeWorkflow(template);
    const source = workflow.stages[0].tasks[0];
    workflow.stages[0].tasks.push({ id: 'follow', name: '后续灰度', type: 'canary',
      config: { taskType: 'subsequent', canaryType: 'first', referenceTaskId: source.id } });
    const config = encodeWorkflow(workflow).stages[0].tasks[2].config;
    expect(config).toMatchObject({ taskType: 'subsequent', team_id: 'team-id', app_id: 8 });
  });

  it('maps live execution status onto the frozen workflow and stable task IDs', () => {
    const execution = decodeExecution({ workflowCrName: 'wf-real-123', phase: 'Running', triggerType: 'schedule',
      triggeredBy: 'scheduler', createdAt: '2026-12-01T09:00:00Z', startedAt: '2026-12-01T09:00:02Z',
      workflow: { ...template, stages: [{ ...template.stages[0], status: { phase: 'Running' }, tasks: [
        { ...template.stages[0].tasks[0], status: { phase: 'Succeeded', message: '已发布', retryCount: 1,
          startTime: '2026-12-01T09:00:02Z', completionTime: '2026-12-01T09:00:12Z' } },
        { ...template.stages[0].tasks[1], status: { phase: 'Waiting' } },
      ] }] } });
    expect(execution.id).toBe('wf-real-123');
    expect(execution.workflowId).toBe('template-uuid');
    expect(execution.workflowName).toBe('真实发布');
    expect(execution.status).toBe('running');
    expect(execution.stages[0].status).toBe('running');
    expect(execution.stages[0].tasks.map(task => task.status)).toEqual(['success', 'running']);
    expect(execution.nodeStatuses[execution.stages[0].tasks[0].id]).toMatchObject({ status: 'success', duration: 10, message: '已发布' });
    expect(isExecutionActive(execution)).toBe(true);
  });

  it('handles pending history without inventing a start time and preserves cancellation', () => {
    const pending = decodeExecution({ workflowCrName: 'wf-pending', phase: 'Pending', workflowName: '待启动',
      triggerType: 'manual', createdAt: '2026-12-01T09:00:00Z' }, 'template-uuid');
    expect(pending.startedAt).toBeNull();
    expect(pending.duration).toBeNull();
    expect(pending.workflowId).toBe('template-uuid');
    expect(pending.stages).toEqual([]);
    const cancelled = decodeExecution({ workflowCrName: 'wf-cancelled', phase: 'Cancelled',
      startedAt: '2026-12-01T09:00:00Z', completedAt: '2026-12-01T09:00:45Z' });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.duration).toBe(45);
    expect(isExecutionActive(cancelled)).toBe(false);
    expect(isExecutionActive({ phase: 'NewUnknownPhase' })).toBe(false);
  });

  it('does not invent Pending when neither server phase nor execution acknowledgment status exists', () => {
    const execution = decodeExecution({ workflowCrName: 'wf-no-status' });
    expect(execution.phase).toBe('');
    expect(execution.status).toBe('unknown');
    expect(isExecutionActive(execution)).toBe(false);
  });

  it.each([
    ['Succeeded', 'success'], ['Failed', 'error'], ['Running', 'running'], ['Waiting', 'running'],
    ['Pending', 'pending'], ['Cancelled', 'cancelled'], ['Skipped', 'skipped'], ['FuturePhase', 'unknown'],
  ])('maps %s without claiming a fabricated successful state', (phase, expected) => {
    expect(normalizePhase(phase)).toBe(expected);
  });
});
