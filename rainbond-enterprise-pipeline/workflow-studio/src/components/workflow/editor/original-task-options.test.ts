import { describe, expect, it, vi } from 'vitest';
import { canEditNotificationText, originalConfigView, referenceTask, selectedReference, taskConfigPatch, type OriginalTaskOptions } from './original-task-options';
import { decodeWorkflow, encodeWorkflow } from '@/lib/workflow-codec';
import type { WorkflowConfig, WorkflowNode, WorkflowTask } from '@/types/workflow';
vi.mock('@/lib/plugin-request', () => ({ getPluginRuntime: () => ({ regionName: 'rainbond' }) }));
const options: OriginalTaskOptions = { teams: [], templates: [], applications: [], domains: [], approvers: [], catalogError: '', targetError: '', approverError: '', regionName: 'rainbond' };
const node = (config: WorkflowConfig, type: WorkflowNode['type'] = 'approval'): WorkflowNode => ({ id: 'task', name: '实际任务名', type, config, position: { x: 0, y: 0 } });

describe('original task fields and executor compatibility', () => {
  it('shows minutes while retaining canonical seconds and supports old string-minute values', () => {
    expect(originalConfigView(node({ timeout: 3600 }), []).config.timeout).toBe(60);
    const legacy = node({ timeout: '30' } as unknown as WorkflowConfig);
    expect(originalConfigView(legacy, []).config.timeout).toBe(30);
    expect(taskConfigPatch(legacy, { timeout: 45 }, options).timeout).toBe(2700);
    expect(taskConfigPatch(node({ timeout: 3600 }), { timeout: '' } as unknown as WorkflowConfig, options).timeout).toBe(3600);
  });

  it('keeps legacy flat Lark identity and message options when editing text', () => {
    const current = node({ channel: 'feishu', receive_id: 'open-user', receive_id_type: 'open_id', msg_type: 'text', content: '{"text":"旧内容"}', uuid: 'same-request', extra: 7 }, 'notification');
    expect(originalConfigView(current, []).config.receivers).toBe('open-user');
    const next = taskConfigPatch(current, { content: '新内容' }, options);
    expect(next).toMatchObject({ channel: 'lark', extra: 7, lark: { receive_ids: ['open-user'], receive_id_type: 'open_id', uuid: 'same-request', msg_type: 'text', content: '{"text":"新内容"}' } });
  });


  it.each(['nested', 'flat'])('clears every legacy recipient fallback on explicit %s recipient edits', (kind) => {
    const provider = { receive_id: 'old-recipient', receive_ids: ['another-old-recipient'], receive_id_type: 'open_id', msg_type: 'text', content: '{"text":"保留内容"}', uuid: 'keep-id' };
    const config = kind === 'nested' ? { channel: 'lark', receive_id: 'flat-fallback', receive_ids: ['flat-list-fallback'], lark: provider, custom: true } : { channel: 'feishu', ...provider, custom: true };
    const cleared = taskConfigPatch(node(config, 'notification'), { receivers: '' }, options);
    const frozen = JSON.parse(JSON.stringify(cleared));
    expect(frozen.lark.receive_ids).toEqual([]);
    expect(frozen.lark.receive_id).toBeUndefined();
    expect(frozen.receive_id).toBeUndefined();
    expect(frozen.receive_ids).toBeUndefined();
    expect(frozen.lark.uuid).toBe('keep-id');
    expect(frozen.custom).toBe(true);
    expect(originalConfigView(node(frozen, 'notification'), []).config.receivers).toBe('');
    const replaced = taskConfigPatch(node(config, 'notification'), { receivers: 'new-recipient' }, options);
    expect(replaced.lark).toMatchObject({ receive_ids: ['new-recipient'], uuid: 'keep-id' });
    expect((replaced.lark as WorkflowConfig).receive_id).toBeUndefined();
  });

  it('never converts complex existing message data through the plain-text editor', () => {
    expect(canEditNotificationText(node({ lark: { msg_type: 'interactive', content: '{"elements":[]}' } }, 'notification'))).toBe(false);
    expect(canEditNotificationText(node({ lark: { msg_type: 'text', content: '{"text":"x","extra":2}' } }, 'notification'))).toBe(false);
    expect(canEditNotificationText(node({ lark: { msg_type: 'text', content: '{"text":"x"}' } }, 'notification'))).toBe(true);
  });

  it('retains real template identity and source when local and cloud IDs coincide', () => {
    const templates = [
      { key: 'local:same-id', id: 'same-id', name: '本地模版', defaultAppName: '本地应用', installFromCloud: false, versions: [] },
      { key: 'cloud:market:same-id', id: 'same-id', name: '云端模版', defaultAppName: '云端应用', installFromCloud: true, marketName: 'market', versions: [] },
    ];
    const current = node({ custom: true }, 'deploy');
    const next = taskConfigPatch(current, { templateId: templates[1].key }, { ...options, templates });
    expect(next).toMatchObject({ custom: true, template_id: 'same-id', install_from_cloud: true, market_name: 'market' });
    expect(originalConfigView(node(next, 'deploy'), templates).config.templateId).toBe(templates[1].key);
  });

  it('clears stale app and domain only when the user explicitly chooses another team', () => {
    const current = node({ app_id: 12, domain_name: 'old.test', template_id: 'template', custom: true }, 'canary');
    const next = taskConfigPatch(current, { team: 'team' }, { ...options, teams: [{ id: 'team', name: '团队', teamName: 'short', regions: [] }] });
    expect(next).toMatchObject({ team_id: 'team', region_name: 'rainbond', application: '', domain_name: '', custom: true, template_id: 'template' });
    expect(next.app_id).toBeUndefined();
  });


  it('turns a following canary back into a first canary without restoring an obsolete target on save', () => {
    const first: WorkflowTask = { id: 'original-first', name: '原首个灰度', type: 'canary', config: { taskType: 'first', team_id: 'old-team', region_name: 'old-region', app_id: 12, template_id: 'old-template', domain_name: 'old-route' } };
    const following = node({ canaryType: 'follow', taskType: 'subsequent', referenceTaskId: first.id, referenceTaskName: first.name, team_id: 'old-team', app_id: 12 }, 'canary');
    const switched = taskConfigPatch(following, { canaryType: 'first' }, options);
    expect(switched.referenceTaskId).toBeUndefined();
    expect(switched.referenceTaskName).toBeUndefined();
    const edited = taskConfigPatch(node(switched, 'canary'), { team_id: 'new-team', region_name: 'rainbond', app_id: 99, template_id: 'new-template', domain_name: 'new-route' }, options);
    const payload = encodeWorkflow({ name: '实际流程', description: '', stages: [{ id: 'stage', name: '阶段', taskLayout: 'serial', tasks: [first, { id: 'second', name: '新的首个灰度', type: 'canary', config: edited }] }], triggers: [] });
    const restored = decodeWorkflow({ uuid: 'real-template', createdAt: '2026-12-02T00:00:00Z', ...payload });
    expect(restored.stages[0].tasks[1].config).toMatchObject({ taskType: 'first', team_id: 'new-team', app_id: 99, template_id: 'new-template', domain_name: 'new-route' });
    expect(restored.stages[0].tasks[1].config.referenceTaskId).toBeUndefined();
  });

  it('uses IDs first, unique legacy task names second, and refuses ambiguous name guessing', () => {
    const task: WorkflowTask = { id: 'first', name: '首个灰度', type: 'canary', config: { team_id: 'real-team', region_name: 'rainbond', app_id: 12 } };
    expect(referenceTask([task], { referenceTaskId: 'first' })).toBe(task);
    expect(referenceTask([task], { referenceTaskId: 'old-id', referenceTaskName: task.name })).toBe(task);
    expect(referenceTask([task, { ...task, id: 'other' }], { referenceTaskName: task.name })).toBeUndefined();
    expect(selectedReference(task, { canaryType: 'follow' })).toMatchObject({ referenceTaskId: 'first', referenceTaskName: task.name, team_id: 'real-team', app_id: 12, taskType: 'subsequent' });
  });
});
