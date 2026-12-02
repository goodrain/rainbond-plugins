import type {
  TaskType, Workflow, WorkflowConfig, WorkflowExecution, WorkflowStage, WorkflowStatus, WorkflowTrigger,
} from '@/types/workflow';

type ObjectValue = Record<string, unknown>;

export function objectValue(value: unknown, label: string): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}格式无效`);
  }
  return value as ObjectValue;
}

function arrayValue(value: unknown, label: string): unknown[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error(`${label}格式无效`);
  return value;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`);
  return value;
}

export function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value || value.startsWith('0001-')) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function normalizePhase(value: unknown): WorkflowStatus {
  switch (String(value || '').toLowerCase()) {
    case 'succeeded': return 'success';
    case 'failed': return 'error';
    case 'running':
    case 'waiting': return 'running';
    case 'pending': return 'pending';
    case 'cancelled': return 'cancelled';
    case 'skipped': return 'skipped';
    default: return 'unknown';
  }
}

export function isExecutionActive(execution: Pick<WorkflowExecution, 'phase'>): boolean {
  return ['pending', 'running', 'waiting'].includes(execution.phase.toLowerCase());
}

function decodeTaskType(value: unknown): TaskType {
  switch (value) {
    case 'deploy': case 'notification': case 'approval': case 'canary': case 'canary-rollback': return value;
    case 'grayscale': return 'canary';
    case 'rollback': return 'canary-rollback';
    default: throw new Error(`不支持的任务类型：${String(value)}`);
  }
}

function encodeTaskType(value: TaskType): string {
  decodeTaskType(value);
  return value === 'canary' ? 'grayscale' : value === 'canary-rollback' ? 'rollback' : value;
}

function configValue(value: unknown): WorkflowConfig {
  return value == null ? {} : { ...objectValue(value, '任务配置') };
}

function statusFields(value: unknown): { status?: WorkflowStatus; phase?: string; message?: string } {
  if (value == null) return {};
  const status = objectValue(value, '执行状态');
  const phase = typeof status.phase === 'string' ? status.phase : '';
  return {
    status: normalizePhase(phase), phase,
    ...(typeof status.message === 'string' ? { message: status.message } : {}),
  };
}

function decodeStages(value: unknown): WorkflowStage[] {
  return arrayValue(value, '流水线阶段').map((entry, stageIndex) => {
    const stage = objectValue(entry, '流水线阶段');
    const layout = stage.taskLayout || 'serial';
    if (layout !== 'parallel' && layout !== 'serial') throw new Error('不支持的阶段执行方式');
    return {
      id: `stage-${stageIndex}`, name: typeof stage.name === 'string' ? stage.name : '', taskLayout: layout,
      ...statusFields(stage.status),
      tasks: arrayValue(stage.tasks, '流水线任务').map((item, taskIndex) => {
        const task = objectValue(item, '流水线任务');
        if ('params' in task && !('config' in task)) throw new Error('任务参数必须保存在 config 中');
        return {
          id: `task-${stageIndex}-${taskIndex}`, name: requiredString(task.name, '任务名称'),
          type: decodeTaskType(task.type), config: configValue(task.config), ...statusFields(task.status),
        };
      }),
    };
  });
}

function decodeTriggers(value: unknown): WorkflowTrigger[] {
  return arrayValue(value, '触发器').map((entry, index) => {
    const trigger = objectValue(entry, '触发器');
    if (trigger.type !== 'schedule' && trigger.type !== 'template_version') {
      throw new Error(`不支持的触发器类型：${String(trigger.type)}`);
    }
    return {
      id: `trigger-${index}`, type: trigger.type, name: typeof trigger.name === 'string' ? trigger.name : '',
      enabled: trigger.enabled === true, config: configValue(trigger.config),
    };
  });
}

export function decodeWorkflow(value: unknown): Workflow {
  const raw = objectValue(value, '流水线');
  const createdAt = parseDate(raw.createdAt);
  return {
    id: requiredString(raw.uuid, '流水线 UUID'), name: requiredString(raw.name, '流水线名称'),
    description: typeof raw.description === 'string' ? raw.description : '', createdAt,
    stages: decodeStages(raw.stages), triggers: decodeTriggers(raw.triggers),
    status: 'pending', executionCount: 0, lastExecutedAt: null,
  };
}

export interface WorkflowInput {
  name: string;
  description: string;
  stages?: WorkflowStage[];
  triggers?: WorkflowTrigger[];
}

export function decodeWorkflowInput(value: unknown): Required<WorkflowInput> {
  const raw = objectValue(value, '流水线配置');
  if (raw.description != null && typeof raw.description !== 'string') throw new Error('流水线描述格式无效');
  return {
    name: requiredString(raw.name, '流水线名称'), description: typeof raw.description === 'string' ? raw.description : '',
    stages: decodeStages(raw.stages), triggers: decodeTriggers(raw.triggers),
  };
}

export function encodeWorkflow(workflow: WorkflowInput) {
  const name = requiredString(workflow.name, '流水线名称');
  if (name.length > 255) throw new Error('流水线名称不能超过 255 个字符');
  const indexedTasks = (workflow.stages || []).flatMap((stage, stageIndex) => stage.tasks.map((task, taskIndex) => ({
    task, storedId: `task-${stageIndex}-${taskIndex}`,
  })));
  const targetKeys = ['team_id', 'region_name', 'app_id', 'template_id', 'market_name', 'install_from_cloud', 'domain_name'];
  const taskConfig = (task: typeof indexedTasks[number]['task'], seen = new Set<string>()): WorkflowConfig => {
    const config = configValue(task.config);
    if (task.type === 'canary' && (config.taskType === 'first' || (!config.taskType && config.canaryType === 'first'))) {
      delete config.referenceTaskId;
      delete config.referenceTaskName;
      return config;
    }
    if (!['canary', 'canary-rollback'].includes(task.type) || (!config.referenceTaskId && !config.referenceTaskName)) return config;
    if (seen.has(task.id)) throw new Error('灰度任务引用不能形成循环');
    const byId = indexedTasks.filter(candidate => candidate.task.id === config.referenceTaskId);
    const matches = byId.length ? byId : indexedTasks.filter(candidate => candidate.task.name === config.referenceTaskName);
    if (matches.length !== 1 || matches[0].task.type !== 'canary' || matches[0].task.id === task.id) {
      throw new Error('无法唯一确定引用的灰度任务，请重新选择');
    }
    const target = matches[0];
    const inherited = taskConfig(target.task, new Set([...seen, task.id]));
    for (const key of targetKeys) {
      delete config[key];
      if (key in inherited) config[key] = inherited[key];
    }
    config.referenceTaskId = target.storedId;
    config.referenceTaskName = target.task.name;
    if (task.type === 'canary') config.taskType = 'subsequent';
    return config;
  };
  return {
    name, description: workflow.description,
    stages: (workflow.stages || []).map(stage => {
      if (stage.taskLayout !== 'serial' && stage.taskLayout !== 'parallel') throw new Error('不支持的阶段执行方式');
      const names = new Set<string>();
      return {
        name: stage.name, taskLayout: stage.taskLayout,
        tasks: stage.tasks.map(task => {
          const taskName = requiredString(task.name, '任务名称');
          if (names.has(taskName)) throw new Error('同一阶段的任务名称不能重复');
          names.add(taskName);
          return { name: taskName, type: encodeTaskType(task.type), config: taskConfig(task) };
        }),
      };
    }),
    triggers: (workflow.triggers || []).map(trigger => {
      if (trigger.type !== 'schedule' && trigger.type !== 'template_version') throw new Error('不支持的触发器类型');
      return { type: trigger.type, name: trigger.name, enabled: trigger.enabled, config: configValue(trigger.config) };
    }),
  };
}

export function decodeExecution(value: unknown, workflowId = ''): WorkflowExecution {
  const raw = objectValue(value, '执行记录');
  const frozen = raw.workflow == null ? {} : objectValue(raw.workflow, '执行快照');
  const phase = typeof raw.phase === 'string' && raw.phase ? raw.phase :
    typeof raw.status === 'string' && raw.status ? raw.status : '';
  const stages = decodeStages(frozen.stages);
  const startedAt = parseDate(raw.startedAt);
  const completedAt = parseDate(raw.completedAt);
  const nodeStatuses: WorkflowExecution['nodeStatuses'] = {};
  const rawStages = arrayValue(frozen.stages, '执行快照阶段');
  stages.forEach((stage, stageIndex) => stage.tasks.forEach((task, taskIndex) => {
    const tasks = arrayValue(objectValue(rawStages[stageIndex], '执行快照阶段').tasks, '执行快照任务');
    const taskRaw = objectValue(tasks[taskIndex], '执行快照任务');
    if (taskRaw.status == null) return;
    const status = objectValue(taskRaw.status, '任务执行状态');
    const start = parseDate(status.startTime);
    const end = parseDate(status.completionTime);
    nodeStatuses[task.id] = {
      status: task.status || 'unknown',
      ...(start && end ? { duration: Math.max(0, (end.getTime() - start.getTime()) / 1000) } : {}),
      ...(typeof status.message === 'string' ? { message: status.message } : {}),
      ...(typeof status.retryCount === 'number' ? { retryCount: status.retryCount } : {}),
    };
  }));
  return {
    id: requiredString(raw.workflowCrName || raw.executionId, '执行 ID'),
    workflowId: typeof frozen.uuid === 'string' ? frozen.uuid : workflowId,
    workflowName: typeof frozen.name === 'string' ? frozen.name : typeof raw.workflowName === 'string' ? raw.workflowName : '',
    phase, status: normalizePhase(phase), triggerType: typeof raw.triggerType === 'string' ? raw.triggerType : 'manual',
    triggeredBy: typeof raw.triggeredBy === 'string' ? raw.triggeredBy : '',
    startedAt, completedAt, createdAt: parseDate(raw.createdAt), stages, nodeStatuses,
    duration: typeof raw.duration === 'number' && Number.isFinite(raw.duration) ? raw.duration :
      startedAt && completedAt ? Math.max(0, (completedAt.getTime() - startedAt.getTime()) / 1000) : null,
  };
}
