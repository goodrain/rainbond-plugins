export type WorkflowStatus = 'success' | 'error' | 'running' | 'pending';

export type TaskType = 'deploy' | 'notification' | 'approval' | 'canary' | 'canary-rollback';

export type TriggerType = 'schedule' | 'template_version';

export interface WorkflowConfig {
  [key: string]: unknown;
  taskName?: string;
  templateId?: string;
  templateName?: string;
  applicationName?: string;
  application?: string;
  approver?: string;
  approvers?: string[];
  canaryType?: 'first' | 'follow';
  channel?: string;
  content?: string;
  cron?: string;
  description?: string;
  domain?: string;
  percentage?: number;
  receivers?: string;
  referenceTaskId?: string;
  referenceTaskName?: string;
  requiredCount?: number;
  stages?: unknown[];
  team?: string;
  timeout?: number;
}

export interface WorkflowTrigger {
  id: string;
  type: TriggerType;
  name: string;
  config: WorkflowConfig;
  enabled: boolean;
}

export interface WorkflowTask {
  id: string;
  type: TaskType;
  name: string;
  config: WorkflowConfig;
  status?: WorkflowStatus;
}

export type StageTaskLayout = 'parallel' | 'serial';

export interface WorkflowStage {
  id: string;
  name: string;
  taskLayout: StageTaskLayout; // 'parallel' = all tasks run in parallel, 'serial' = all tasks run sequentially
  tasks: WorkflowTask[]; // Tasks are always displayed vertically
  status?: WorkflowStatus;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  status: WorkflowStatus;
  executionCount: number;
  lastExecutedAt: Date | null;
  createdAt: Date;
  triggers: WorkflowTrigger[];
  stages: WorkflowStage[];
}

// Legacy node type for backward compatibility
export interface WorkflowNode {
  id: string;
  type: TaskType;
  name: string;
  position: { x: number; y: number };
  config: WorkflowConfig;
  status?: WorkflowStatus;
}

export interface WorkflowConnection {
  id: string;
  sourceNodeId: string;
  targetNodeId: string;
  sourceHandle?: string;
  targetHandle?: string;
}

export interface WorkflowExecution {
  id: string;
  workflowId: string;
  workflowName: string;
  status: WorkflowStatus;
  triggerType: 'manual' | 'template_publish';
  triggeredBy: string;
  startedAt: Date;
  completedAt: Date | null;
  duration: number | null;
  nodeStatuses: Record<string, { status: WorkflowStatus; duration?: number }>;
}

// Task type definitions for selection dialog
export interface TaskTypeDefinition {
  type: TaskType;
  name: string;
  description: string;
  category: 'deploy' | 'collaboration';
}

export const TASK_TYPE_DEFINITIONS: TaskTypeDefinition[] = [
  {
    type: 'deploy',
    name: '部署',
    description: '部署应用到指定团队和项目',
    category: 'deploy',
  },
  {
    type: 'canary',
    name: '灰度发布',
    description: '逐步切换流量，平滑升级应用版本',
    category: 'deploy',
  },
  {
    type: 'canary-rollback',
    name: '灰度回滚',
    description: '回滚指定的灰度发布任务',
    category: 'deploy',
  },
  {
    type: 'notification',
    name: '通知',
    description: '发送通知消息到指定渠道',
    category: 'collaboration',
  },
  {
    type: 'approval',
    name: '人工审核',
    description: '等待人工审批后继续执行',
    category: 'collaboration',
  },
];

export const TASK_CATEGORIES = [
  { id: 'deploy', name: '部署' },
  { id: 'collaboration', name: '项目协同' },
] as const;
