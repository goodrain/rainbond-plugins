import { useEffect, useState } from 'react';
import {
  PartialTemplateCatalogError, loadTeams, loadTemplates, loadApplications, loadDomains, loadApprovers,
  type TeamOption, type TemplateOption, type ApplicationOption, type DomainOption, type ApproverOption,
} from '@/lib/pipeline-metadata';
import { getPluginRuntime } from '@/lib/plugin-request';
import type { WorkflowConfig, WorkflowNode, WorkflowTask } from '@/types/workflow';

export const stringValue = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const recordValue = (value: unknown): WorkflowConfig => value && typeof value === 'object' && !Array.isArray(value) ? value as WorkflowConfig : {};

function larkProvider(config: WorkflowConfig): WorkflowConfig {
  if (config.lark && typeof config.lark === 'object' && !Array.isArray(config.lark)) return recordValue(config.lark);
  return Object.fromEntries(['receive_id_type', 'receive_id', 'receive_ids', 'msg_type', 'content', 'uuid'].filter(key => config[key] !== undefined).map(key => [key, config[key]]));
}

export function useOriginalTaskOptions(node: WorkflowNode | null) {
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [applications, setApplications] = useState<ApplicationOption[]>([]);
  const [domains, setDomains] = useState<DomainOption[]>([]);
  const [approvers, setApprovers] = useState<ApproverOption[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [targetError, setTargetError] = useState('');
  const [approverError, setApproverError] = useState('');
  const config = node?.config || {};
  const teamId = stringValue(config.team_id || config.team);
  const team = teams.find(item => item.id === teamId);
  const teamName = team?.teamName;
  const regionName = stringValue(config.region_name) || getPluginRuntime().regionName || '';
  const appId = stringValue(config.app_id || config.application);
  const needsTargets = node?.type === 'canary';
  const needsCatalog = node?.type === 'deploy' || needsTargets;

  useEffect(() => {
    if (!needsCatalog) return;
    const controller = new AbortController();
    setCatalogError('');
    void loadTeams({ signal: controller.signal }).then(value => { if (!controller.signal.aborted) setTeams(value); })
      .catch(error => { if (!controller.signal.aborted) setCatalogError(error instanceof Error ? error.message : '无法加载团队'); });
    return () => controller.abort();
  }, [needsCatalog]);

  useEffect(() => {
    if (!needsCatalog) {
      setTemplates([]);
      setLoadingTemplates(false);
      return;
    }
    const controller = new AbortController();
    setLoadingTemplates(true);
    setCatalogError('');
    void loadTemplates({
      teamName: team?.teamName,
      signal: controller.signal,
      cacheCloud: true,
      onProgress: partial => {
        if (!controller.signal.aborted) setTemplates(partial);
      },
    }).then(value => { if (!controller.signal.aborted) setTemplates(value); })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof PartialTemplateCatalogError) setTemplates(error.availableTemplates);
        else setTemplates([]);
        setCatalogError(error instanceof Error ? error.message : '无法加载应用模版');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingTemplates(false);
      });
    return () => controller.abort();
  }, [needsCatalog, team?.teamName]);

  useEffect(() => {
    setApplications([]); setDomains([]); setTargetError('');
    if (!needsTargets || !teamName || !regionName) return;
    const controller = new AbortController();
    void loadApplications(teamName, regionName, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setApplications(value); })
      .catch(error => { if (!controller.signal.aborted) setTargetError(error instanceof Error ? error.message : '无法加载应用'); });
    return () => controller.abort();
  }, [needsTargets, teamName, regionName]);

  useEffect(() => {
    setDomains([]);
    if (!needsTargets || !teamName || !regionName || !appId) return;
    const controller = new AbortController();
    void loadDomains(teamName, regionName, appId, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setDomains(value); })
      .catch(error => { if (!controller.signal.aborted) setTargetError(error instanceof Error ? error.message : '无法加载域名'); });
    return () => controller.abort();
  }, [needsTargets, teamName, regionName, appId]);

  useEffect(() => {
    setApprovers([]); setApproverError('');
    if (node?.type !== 'approval') return;
    const controller = new AbortController();
    void loadApprovers({ signal: controller.signal }).then(value => { if (!controller.signal.aborted) setApprovers(value); })
      .catch(error => { if (!controller.signal.aborted) setApproverError(error instanceof Error ? error.message : '无法加载审批人'); });
    return () => controller.abort();
  }, [node?.type]);

  return { teams, templates, loadingTemplates, applications, domains, approvers, catalogError, targetError, approverError, regionName };
}

export type OriginalTaskOptions = ReturnType<typeof useOriginalTaskOptions>;

export function originalConfigView(node: WorkflowNode, templates: TemplateOption[]): WorkflowNode {
  const config = node.config || {};
  const template = templates.find(item => item.id === stringValue(config.template_id || config.templateId) &&
    (config.install_from_cloud === undefined || item.installFromCloud === config.install_from_cloud) &&
    (!config.market_name || item.marketName === config.market_name));
  const provider = larkProvider(config);
  let content = stringValue(provider.content ?? config.content);
  try { const parsed = JSON.parse(content); if (typeof parsed.text === 'string') content = parsed.text; } catch { /* Legacy plain text remains editable. */ }
  const receivers = Array.isArray(provider.receive_ids) ? provider.receive_ids.join(',') : stringValue(provider.receive_id || config.receive_id || config.receivers);
  return { ...node, config: { ...config,
    templateId: template?.key || stringValue(config.template_id || config.templateId),
    applicationName: stringValue(config.app_name ?? config.applicationName),
    team: stringValue(config.team_id || config.team), application: stringValue(config.app_id ?? config.application),
    domain: stringValue(config.domain_name || config.domain),
    canaryType: config.taskType === 'subsequent' ? 'follow' : config.canaryType || 'first',
    percentage: config.gray_ratio ?? config.percentage,
    channel: config.channel === 'lark' ? 'feishu' : config.channel,
    content, receivers,
    description: stringValue(config.approval_description ?? config.description),
    timeout: config.timeout === undefined ? undefined : (typeof config.timeout === 'string' ? Number(config.timeout) : Number(config.timeout) / 60),
  } };
}

export function referenceTask(tasks: WorkflowTask[], config: WorkflowConfig) {
  const byId = tasks.find(task => task.id === config.referenceTaskId);
  if (byId) return byId;
  const named = tasks.filter(task => task.name === config.referenceTaskName);
  return named.length === 1 ? named[0] : undefined;
}

export function selectedReference(task: WorkflowTask, config: WorkflowConfig): WorkflowConfig {
  const source = task.config;
  return {
    team_id: source.team_id || source.team, region_name: source.region_name,
    app_id: source.app_id ?? (source.application ? Number(source.application) : undefined),
    template_id: source.template_id || source.templateId, domain_name: source.domain_name || source.domain,
    install_from_cloud: source.install_from_cloud, market_name: source.market_name,
    referenceTaskId: task.id, referenceTaskName: task.name,
    ...(config.canaryType === 'follow' || config.taskType === 'subsequent' ? { taskType: 'subsequent', canaryType: 'follow' } : {}),
  };
}

export function taskConfigPatch(node: WorkflowNode, updates: WorkflowConfig, options: OriginalTaskOptions): WorkflowConfig {
  const config = { ...node.config, ...updates };
  if ('templateId' in updates) {
    const template = options.templates.find(item => item.key === updates.templateId);
    if (template) Object.assign(config, { templateId: template.id, template_id: template.id, templateName: template.name,
      install_from_cloud: template.installFromCloud, market_name: template.marketName || '' });
  }
  if ('team' in updates) {
    const team = options.teams.find(item => item.id === updates.team);
    if (team) {
      Object.assign(config, { team_id: team.id, teamName: team.name, region_name: getPluginRuntime().regionName || options.regionName });
      if (node.type === 'canary') Object.assign(config, { application: '', app_id: undefined, domain: '', domain_name: '' });
    }
  }
  if ('applicationName' in updates) config.app_name = stringValue(updates.applicationName);
  if ('application' in updates) Object.assign(config, { app_id: Number(updates.application), domain: '', domain_name: '' });
  if ('domain' in updates) config.domain_name = stringValue(updates.domain);
  if ('canaryType' in updates) {
    config.taskType = updates.canaryType === 'follow' ? 'subsequent' : 'first';
    if (updates.canaryType === 'first') { delete config.referenceTaskId; delete config.referenceTaskName; }
  }
  if ('percentage' in updates) config.gray_ratio = Number(updates.percentage);
  if (node.type === 'notification' && ('content' in updates || 'receivers' in updates || 'channel' in updates)) {
    const provider = { ...larkProvider(config) };
    if ('receivers' in updates) {
      // An explicitly cleared recipient must not fall back to a previous
      // single-recipient field in the Executor's compatibility path.
      delete provider.receive_id;
      delete config.receive_id; delete config.receive_ids;
    }
    const recipients = stringValue(updates.receivers ?? originalConfigView(node, options.templates).config.receivers).split(',').map(item => item.trim()).filter(Boolean);
    config.channel = config.channel === 'feishu' ? 'lark' : config.channel;
    config.lark = { ...provider, receive_id_type: provider.receive_id_type || 'user_id', msg_type: provider.msg_type || 'text',
      receive_ids: recipients, content: 'content' in updates ? JSON.stringify({ text: stringValue(updates.content) }) : provider.content || config.content };
  }
  if (node.type === 'approval') {
    if ('description' in updates) config.approval_description = stringValue(updates.description);
    if (!config.approval_title) config.approval_title = node.name;
    if ('timeout' in updates) config.timeout = stringValue(updates.timeout) === '' ? 3600 : Number(updates.timeout) * 60;
  }
  return config;
}

export function canEditNotificationText(node: WorkflowNode) {
  const provider = larkProvider(node.config);
  const kind = stringValue(provider.msg_type || node.config.msg_type);
  if (kind && kind !== 'text') return false;
  const content = stringValue(provider.content ?? node.config.content);
  if (!content) return true;
  try {
    const parsed = JSON.parse(content);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.text === 'string' && Object.keys(parsed).length === 1;
  } catch { return true; }
}
