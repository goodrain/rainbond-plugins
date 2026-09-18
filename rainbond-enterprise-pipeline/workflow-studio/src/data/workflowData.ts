import type { WorkflowStage, Workflow } from '@/types/workflow';

// Mock workflow stages data - each workflow has its own stages
export const workflowStagesData: Record<string, WorkflowStage[]> = {
  '1': [
    {
      id: 'stage-1',
      name: '开发环境部署',
      taskLayout: 'parallel',
      tasks: [
        { id: 'task-1-1', type: 'deploy', name: '部署前端', config: { team: 'team-1', application: 'app-1', templateId: 'template-2' } },
        { id: 'task-1-2', type: 'deploy', name: '部署后端API', config: { team: 'team-1', application: 'app-2', templateId: 'template-1' } },
        { id: 'task-1-3', type: 'deploy', name: '部署数据库', config: { team: 'team-1', application: 'app-3', templateId: 'template-3' } },
        { id: 'task-1-4', type: 'notification', name: '开发环境部署通知', config: { channel: 'dingtalk', content: '开发环境部署完成' } },
      ],
    },
    {
      id: 'stage-2',
      name: '测试环境部署',
      taskLayout: 'serial',
      tasks: [
        { id: 'task-2-1', type: 'approval', name: '测试负责人审批', config: { approver: 'user-2' } },
        { id: 'task-2-2', type: 'deploy', name: '部署前端', config: { team: 'team-2', application: 'app-1', templateId: 'template-2' } },
        { id: 'task-2-3', type: 'deploy', name: '部署后端API', config: { team: 'team-2', application: 'app-2', templateId: 'template-1' } },
        { id: 'task-2-4', type: 'notification', name: '测试环境通知', config: { channel: 'feishu' } },
      ],
    },
    {
      id: 'stage-3',
      name: '预发布环境',
      taskLayout: 'serial',
      tasks: [
        { id: 'task-3-1', type: 'approval', name: '产品经理审批', config: { approver: 'user-1' } },
        { id: 'task-3-2', type: 'approval', name: '技术负责人审批', config: { approver: 'user-3' } },
        { id: 'task-3-3', type: 'deploy', name: '部署预发布环境', config: { team: 'team-2', application: 'app-1', templateId: 'template-1' } },
      ],
    },
    {
      id: 'stage-4',
      name: '生产环境发布',
      taskLayout: 'serial',
      tasks: [
        { id: 'task-4-1', type: 'approval', name: '运维总监审批', config: { approver: 'user-3', timeout: 60 } },
        { id: 'task-4-2', type: 'deploy', name: '灰度发布 10%', config: { team: 'team-3', application: 'app-1', templateId: 'template-1' } },
        { id: 'task-4-3', type: 'approval', name: '灰度验证确认', config: { approver: 'user-1' } },
        { id: 'task-4-4', type: 'deploy', name: '全量发布', config: { team: 'team-3', application: 'app-1', templateId: 'template-1' } },
        { id: 'task-4-5', type: 'notification', name: '发布完成通知', config: { channel: 'email', receivers: 'all@company.com' } },
        { id: 'task-4-6', type: 'notification', name: '钉钉群通知', config: { channel: 'dingtalk' } },
      ],
    },
  ],
  '2': [
    {
      id: 'stage-1',
      name: '代码检查',
      taskLayout: 'serial',
      tasks: [
        { id: 'task-1-1', type: 'deploy', name: '运行单元测试', config: {} },
      ],
    },
    {
      id: 'stage-2',
      name: '自动部署',
      taskLayout: 'serial',
      tasks: [
        { id: 'task-2-1', type: 'deploy', name: '部署测试环境', config: { team: 'team-test', application: 'app-main' } },
        { id: 'task-2-2', type: 'notification', name: '部署结果通知', config: { channel: 'feishu' } },
      ],
    },
  ],
  '3': [
    {
      id: 'stage-1',
      name: '数据库备份',
      taskLayout: 'serial',
      tasks: [
        { id: 'task-1-1', type: 'deploy', name: '全量备份', config: {} },
        { id: 'task-1-2', type: 'notification', name: '备份完成通知', config: { channel: 'email' } },
      ],
    },
  ],
  '4': [], // Empty workflow
};

// Mock workflows list
export const mockWorkflows: Workflow[] = [
  {
    id: '1',
    name: '生产环境部署',
    description: '自动化部署微服务应用到生产环境，包含健康检查和回滚机制',
    status: 'success',
    executionCount: 28,
    lastExecutedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    createdAt: new Date('2024-01-10'),
    triggers: [
      { id: 't1', type: 'schedule', name: '每日定时', config: { cron: '0 2 * * *' }, enabled: true },
    ],
    stages: workflowStagesData['1'],
  },
  {
    id: '2',
    name: '测试环境自动部署',
    description: '代码提交后自动触发测试环境部署',
    status: 'running',
    executionCount: 156,
    lastExecutedAt: new Date(Date.now() - 15 * 60 * 1000),
    createdAt: new Date('2024-01-05'),
    triggers: [
      { id: 't2', type: 'template_version', name: '模版更新触发', config: { templateId: 'tpl-001' }, enabled: true },
    ],
    stages: workflowStagesData['2'],
  },
  {
    id: '3',
    name: '数据库备份流水线',
    description: '每日定时备份数据库到对象存储',
    status: 'error',
    executionCount: 45,
    lastExecutedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    createdAt: new Date('2024-01-08'),
    triggers: [],
    stages: workflowStagesData['3'],
  },
  {
    id: '4',
    name: '新服务初始化',
    description: '',
    status: 'pending',
    executionCount: 0,
    lastExecutedAt: null,
    createdAt: new Date('2024-01-15'),
    triggers: [],
    stages: workflowStagesData['4'],
  },
];

// Helper to get stages for a specific workflow
export function getWorkflowStages(workflowId: string): WorkflowStage[] {
  return workflowStagesData[workflowId] || [];
}

// Helper to get workflow info
export function getWorkflowById(workflowId: string): Workflow | undefined {
  return mockWorkflows.find(w => w.id === workflowId);
}
