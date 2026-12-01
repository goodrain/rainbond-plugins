import { CheckCircle, XCircle, Loader2, Clock, Ban, SkipForward, CircleHelp } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WorkflowStatus } from '@/types/workflow';

interface StatusBadgeProps {
  status: WorkflowStatus;
  showIcon?: boolean;
  className?: string;
}

const statusConfig: Record<WorkflowStatus, { label: string; className: string; icon: React.ElementType }> = {
  success: {
    label: '成功',
    className: 'status-badge status-success',
    icon: CheckCircle,
  },
  error: {
    label: '失败',
    className: 'status-badge status-error',
    icon: XCircle,
  },
  running: {
    label: '运行中',
    className: 'status-badge status-running',
    icon: Loader2,
  },
  cancelled: { label: '已取消', className: 'status-badge status-pending', icon: Ban },
  skipped: { label: '已跳过', className: 'status-badge status-pending', icon: SkipForward },
  unknown: { label: '未知状态', className: 'status-badge status-pending', icon: CircleHelp },
  pending: {
    label: '待执行',
    className: 'status-badge status-pending',
    icon: Clock,
  },
};

export function StatusBadge({ status, showIcon = true, className }: StatusBadgeProps) {
  const config = statusConfig[status] || statusConfig.unknown;
  const Icon = config.icon;

  return (
    <span className={cn(config.className, className)}>
      {showIcon && (
        <Icon className={cn('w-3.5 h-3.5 mr-1', status === 'running' && 'animate-spin')} />
      )}
      {config.label}
    </span>
  );
}
