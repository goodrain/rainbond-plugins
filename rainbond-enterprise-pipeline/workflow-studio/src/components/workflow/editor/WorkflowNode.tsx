import { Rocket, Bell, UserCheck, CheckCircle, XCircle, Loader2, GitBranch, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WorkflowNode as WorkflowNodeType, WorkflowStatus, TaskType } from '@/types/workflow';

interface WorkflowNodeProps {
  node: WorkflowNodeType;
  selected: boolean;
  onClick: () => void;
  onMouseDown?: (e: React.MouseEvent) => void;
}

const nodeConfig: Record<
  TaskType,
  { icon: React.ElementType; borderColor: string; title: string }
> = {
  deploy: {
    icon: Rocket,
    borderColor: 'border-green-500',
    title: '部署应用',
  },
  canary: {
    icon: GitBranch,
    borderColor: 'border-purple-500',
    title: '灰度发布',
  },
  'canary-rollback': {
    icon: RotateCcw,
    borderColor: 'border-orange-500',
    title: '灰度回滚',
  },
  notification: {
    icon: Bell,
    borderColor: 'border-blue-500',
    title: '通知',
  },
  approval: {
    icon: UserCheck,
    borderColor: 'border-yellow-500',
    title: '人工审核',
  },
};

const statusIcons: Record<WorkflowStatus, React.ElementType | null> = {
  success: CheckCircle,
  error: XCircle,
  running: Loader2,
  pending: null,
  cancelled: XCircle,
  skipped: null,
  unknown: null,
};

const statusColors: Record<WorkflowStatus, string> = {
  success: 'text-green-500',
  error: 'text-red-500',
  running: 'text-blue-500',
  pending: 'text-gray-400',
  cancelled: 'text-gray-400',
  skipped: 'text-gray-400',
  unknown: 'text-gray-400',
};

export function WorkflowNodeComponent({ node, selected, onClick, onMouseDown }: WorkflowNodeProps) {
  const config = nodeConfig[node.type];
  const Icon = config.icon;
  const StatusIcon = node.status ? statusIcons[node.status] : null;

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    onClick();
  };

  return (
    <div
      className={cn(
        'workflow-node cursor-pointer',
        config.borderColor,
        selected && 'ring-2 ring-primary ring-offset-2'
      )}
      style={{
        position: 'absolute',
        left: node.position.x,
        top: node.position.y,
      }}
      onClick={handleClick}
      onMouseDown={onMouseDown}
    >
      {/* Top connector */}
      <div className="node-connector -top-1.5 left-1/2 -translate-x-1/2" />

      {/* Header */}
      <div className="flex items-center gap-2 p-3 border-b border-border">
        <div className="p-1.5 rounded bg-muted">
          <Icon className="w-4 h-4 text-muted-foreground" />
        </div>
        <span className="font-medium text-sm flex-1">{node.name || config.title}</span>
        {StatusIcon && (
          <StatusIcon
            className={cn(
              'w-4 h-4',
              statusColors[node.status!],
              node.status === 'running' && 'animate-spin'
            )}
          />
        )}
      </div>

      {/* Content */}
      <div className="p-3">
        {node.type === 'deploy' && (
          <div className="space-y-1 text-xs text-muted-foreground">
            <div>团队：{String(node.config?.team_id || '未配置')}</div>
            <div>应用：{String(node.config?.app_name || node.config?.app_id || '未配置')}</div>
          </div>
        )}
        {node.type === 'notification' && (
          <div className="text-xs text-muted-foreground">
            渠道：{node.config?.channel || '未配置'}
          </div>
        )}
        {node.type === 'approval' && (
          <div className="text-xs text-muted-foreground">
            审批人：{(Array.isArray(node.config?.approvers) ? node.config.approvers.join(', ') : '') || '未配置'}
          </div>
        )}
        {node.type === 'canary' && (
          <div className="space-y-1 text-xs text-muted-foreground">
            <div>应用：{String(node.config?.app_name || node.config?.app_id || '未配置')}</div>
            <div>阶段：{node.config?.stages?.length || 0} 个</div>
          </div>
        )}
        {node.type === 'canary-rollback' && (
          <div className="text-xs text-muted-foreground">
            回滚任务：{node.config?.referenceTaskName || '未配置'}
          </div>
        )}
      </div>

      {/* Bottom connector */}
      <div className="node-connector -bottom-1.5 left-1/2 -translate-x-1/2" />
    </div>
  );
}
