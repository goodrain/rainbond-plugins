import { OperationOutcomeUnknownError, pluginRequest, pluginRequestText } from './plugin-request';
import { load as loadYaml } from 'js-yaml';
import {
  decodeExecution, decodeWorkflow, decodeWorkflowInput, encodeWorkflow, objectValue,
  type WorkflowInput,
} from './workflow-codec';
import type { Workflow, WorkflowExecution } from '@/types/workflow';

export { isExecutionActive } from './workflow-codec';
export type { WorkflowInput } from './workflow-codec';
export interface ApiOptions { signal?: AbortSignal }

export class CommittedWorkflowOperationError extends OperationOutcomeUnknownError {
  readonly resourceId?: string;
  constructor(resourceId?: string) {
    super();
    this.name = 'CommittedWorkflowOperationError';
    this.message = '操作已提交，但未能读取完整记录，请先核对服务端列表或执行历史，避免重复提交';
    this.resourceId = resourceId;
  }
}

const templatesPath = '/api/v1/workflows/templates';
const executionsPath = '/api/v1/workflows/executions';
const pageSize = 100;

function resourceId(id: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('流水线或执行 ID 无效');
  return encodeURIComponent(id);
}

function templatePath(id: string): string { return `${templatesPath}/${resourceId(id)}`; }
function executionPath(id: string): string { return `${executionsPath}/${resourceId(id)}`; }

function readPage(value: unknown): { items: unknown[]; total: number } {
  const page = objectValue(value, '分页响应');
  if (!Number.isSafeInteger(page.total) || Number(page.total) < 0) throw new Error('分页记录数量无效');
  if (page.items != null && !Array.isArray(page.items)) throw new Error('分页记录格式无效');
  const items = (page.items || []) as unknown[];
  return { items, total: Number(page.total) };
}

async function readAll(path: string, options?: ApiOptions): Promise<unknown[]> {
  const result: unknown[] = [];
  let page = 1;
  while (true) {
    const data = readPage(await pluginRequest(`${path}?page=${page}&pageSize=${pageSize}`, options));
    result.push(...data.items);
    if (result.length >= data.total) return result;
    if (!data.items.length) throw new Error('分页数据不完整，请重新加载');
    page += 1;
  }
}

async function mapWithConcurrency<T, U>(items: T[], callback: (item: T) => Promise<U>): Promise<U[]> {
  const results = new Array<U>(items.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(5, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await callback(items[index]);
    }
  }));
  return results;
}

function jsonBody(method: string, data: unknown, options?: ApiOptions): RequestInit {
  return { ...options, method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

export async function listWorkflows(options?: ApiOptions): Promise<Workflow[]> {
  const templates = (await readAll(templatesPath, options)).map(decodeWorkflow);
  // The existing templates endpoint does not include execution summaries.
  // Read one latest execution per template, with a bounded request fan-out.
  return mapWithConcurrency(templates, async workflow => {
    const recent = readPage(await pluginRequest(`${templatePath(workflow.id)}/executions?page=1&pageSize=1`, options));
    if (!recent.total) return workflow;
    if (!recent.items.length) throw new Error('执行记录不完整，请重新加载');
    const execution = decodeExecution(recent.items[0], workflow.id);
    return { ...workflow, executionCount: recent.total, status: execution.status,
      lastExecutedAt: execution.startedAt || execution.createdAt };
  });
}

export async function getWorkflow(id: string, options?: ApiOptions): Promise<Workflow> {
  return decodeWorkflow(await pluginRequest(templatePath(id), options));
}

export async function createWorkflow(input: WorkflowInput, options?: ApiOptions): Promise<Workflow> {
  const result = await pluginRequest(templatesPath, jsonBody('POST', encodeWorkflow(input), options));
  try { return decodeWorkflow(result); } catch {
    const id = result && typeof result === 'object' && 'uuid' in result && typeof result.uuid === 'string' ? result.uuid : undefined;
    throw new CommittedWorkflowOperationError(id);
  }
}

export async function saveWorkflow(workflow: Workflow, options?: ApiOptions): Promise<Workflow> {
  await pluginRequest(templatePath(workflow.id), jsonBody('PUT', encodeWorkflow(workflow), options));
  try { return await getWorkflow(workflow.id, options); } catch {
    throw new CommittedWorkflowOperationError(workflow.id);
  }
}

export async function deleteWorkflow(id: string, options?: ApiOptions): Promise<void> {
  await pluginRequest(templatePath(id), { ...options, method: 'DELETE' });
}

export async function importWorkflowYaml(yaml: string, options?: ApiOptions): Promise<Workflow> {
  if (!yaml.trim()) throw new Error('请填写流水线 YAML');
  // Reject unsupported content before a successful server import can create a
  // template which this editor cannot safely read or save. Send the original
  // YAML unchanged, retaining native executor config fields and scalar types.
  encodeWorkflow(decodeWorkflowInput(loadYaml(yaml)));
  const result = await pluginRequest(`${templatesPath}/import`, {
    ...options, method: 'POST', headers: { 'Content-Type': 'text/yaml' }, body: yaml,
  });
  let id: string | undefined;
  try {
    const data = objectValue(result, '导入结果');
    if (typeof data.uuid !== 'string') throw new Error('导入结果缺少流水线 UUID');
    id = data.uuid;
    return await getWorkflow(id, options);
  } catch { throw new CommittedWorkflowOperationError(id); }
}

export async function exportWorkflowYaml(id: string, options?: ApiOptions): Promise<string> {
  return pluginRequestText(`${templatePath(id)}/export`, options);
}

export async function executeWorkflow(id: string, options?: ApiOptions): Promise<WorkflowExecution> {
  // POST acknowledges the committed execution ID. Do not mask that success
  // behind another read, or retry a POST when monitoring is temporarily down.
  const result = await pluginRequest(`${templatePath(id)}/execute`, { ...options, method: 'POST' });
  try { return decodeExecution(result, id); } catch {
    const executionId = result && typeof result === 'object' && 'executionId' in result && typeof result.executionId === 'string' ? result.executionId : undefined;
    throw new CommittedWorkflowOperationError(executionId);
  }
}

export async function listWorkflowExecutions(id: string, options?: ApiOptions): Promise<WorkflowExecution[]> {
  return (await readAll(`${templatePath(id)}/executions`, options)).map(item => decodeExecution(item, id));
}

export async function getWorkflowExecution(id: string, options?: ApiOptions): Promise<WorkflowExecution> {
  return decodeExecution(await pluginRequest(executionPath(id), options));
}

export async function getWorkflowLogs(id: string, options?: ApiOptions): Promise<string> {
  const result = objectValue(await pluginRequest(`${executionPath(id)}/logs`, options), '执行日志');
  if (typeof result.logs !== 'string') throw new Error('执行日志格式无效');
  return result.logs;
}

export async function cancelWorkflowExecution(id: string, options?: ApiOptions): Promise<void> {
  await pluginRequest(`${executionPath(id)}/cancel`, { ...options, method: 'POST' });
}
