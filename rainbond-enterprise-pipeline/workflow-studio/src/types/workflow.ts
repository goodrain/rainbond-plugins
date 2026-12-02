export type WorkflowStatus = 'success' | 'error' | 'running' | 'pending' | 'cancelled' | 'skipped' | 'unknown';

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
  team_id?: string;
  region_name?: string;
  app_name?: string;
  app_id?: number;
  template_id?: string;
  market_name?: string;
  install_from_cloud?: boolean;
  domain_name?: string;
  gray_ratio?: number;
  taskType?: 'first' | 'subsequent';
  approval_title?: string;
  approval_description?: string;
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
  phase?: string;
  message?: string;
}

export type StageTaskLayout = 'parallel' | 'serial';

export interface WorkflowStage {
  id: string;
  name: string;
  taskLayout: StageTaskLayout; // 'parallel' = all tasks run in parallel, 'serial' = all tasks run sequentially
  tasks: WorkflowTask[]; // Tasks are always displayed vertically
  status?: WorkflowStatus;
  phase?: string;
}

export interface Workflow {
  id: string;
  name: string;
  description: string;
  status: WorkflowStatus;
  executionCount: number;
  lastExecutedAt: Date | null;
  createdAt: Date | null;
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
  phase: string;
  triggerType: string;
  triggeredBy: string;
  startedAt: Date | null;
  createdAt: Date | null;
  completedAt: Date | null;
  duration: number | null;
  stages: WorkflowStage[];
  nodeStatuses: Record<string, { status: WorkflowStatus; duration?: number; message?: string; retryCount?: number }>;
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
