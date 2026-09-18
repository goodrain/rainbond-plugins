import { useRef } from 'react';
import { CheckCircle, XCircle, Loader2, Clock, Rocket, Bell, UserCheck, ArrowDown, Layers } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WorkflowStage, WorkflowStatus, TaskType, StageTaskLayout } from '@/types/workflow';
import { Badge } from '@/components/ui/badge';

interface MonitorCanvasProps {
  stages: WorkflowStage[];
  selectedTaskId: string | null;
  onTaskSelect: (taskId: string | null) => void;
  zoom: number;
}

const getTaskIcon = (type: TaskType) => {
  switch (type) {
    case 'deploy':
      return Rocket;
    case 'notification':
      return Bell;
    case 'approval':
      return UserCheck;
    default:
      return Rocket;
  }
};

const getStatusIcon = (status?: WorkflowStatus) => {
  switch (status) {
    case 'success':
      return CheckCircle;
    case 'error':
      return XCircle;
    case 'running':
      return Loader2;
    default:
      return Clock;
  }
};

const getStatusStyles = (status?: WorkflowStatus) => {
  switch (status) {
    case 'success':
      return {
        bg: 'bg-green-500/10',
        border: 'border-green-500',
        icon: 'text-green-500',
        ring: 'ring-green-500',
      };
    case 'error':
      return {
        bg: 'bg-destructive/10',
        border: 'border-destructive',
        icon: 'text-destructive',
        ring: 'ring-destructive',
      };
    case 'running':
      return {
        bg: 'bg-primary/10',
        border: 'border-primary',
        icon: 'text-primary',
        ring: 'ring-primary',
      };
    default:
      return {
        bg: 'bg-muted/50',
        border: 'border-muted-foreground/30',
        icon: 'text-muted-foreground',
        ring: 'ring-muted-foreground',
      };
  }
};

const getStageStatusStyles = (status?: WorkflowStatus) => {
  switch (status) {
    case 'success':
      return 'border-green-500 bg-green-500/5';
    case 'error':
      return 'border-destructive bg-destructive/5';
    case 'running':
      return 'border-primary bg-primary/5';
    default:
      return 'border-border';
  }
};

const getLayoutIcon = (layout: StageTaskLayout) => {
  return layout === 'parallel' ? Layers : ArrowDown;
};

const getLayoutLabel = (layout: StageTaskLayout) => {
  return layout === 'parallel' ? '并行' : '串行';
};

export function MonitorCanvas({
  stages,
  selectedTaskId,
  onTaskSelect,
  zoom,
}: MonitorCanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null);

  const handleCanvasClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.hasAttribute('data-canvas-bg') || target === canvasRef.current) {
      onTaskSelect(null);
    }
  };

  return (
    <div
      ref={canvasRef}
      className="absolute inset-0 bg-muted/20 overflow-auto"
      data-canvas-bg
      onClick={handleCanvasClick}
    >
      <div
        className="relative p-8 min-h-full min-w-max"
        style={{
          transform: `scale(${zoom})`,
          transformOrigin: 'top left',
        }}
      >
        <div className="flex items-start gap-0 py-8 px-4">
          {/* Start */}
          <div className="flex items-center shrink-0">
            <div className="px-4 py-1.5 bg-foreground text-background text-xs font-medium rounded-full shadow-sm">
              开始
            </div>
            <div className="w-6 h-px bg-border" />
          </div>

          {/* Stages */}
          {stages.map((stage, stageIndex) => {
            const stageStyles = getStageStatusStyles(stage.status);
            const LayoutIcon = getLayoutIcon(stage.taskLayout);
            
            return (
              <div key={stage.id} className="flex items-center shrink-0">
                {/* Stage container */}
                <div
                  className={cn(
                    'relative bg-background border rounded-xl shadow-sm transition-all flex flex-col min-w-[160px]',
                    stageStyles
                  )}
                >
                  {/* Stage header */}
                  <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                    <div className="flex items-center gap-2">
                      {stage.status === 'running' && (
                        <Loader2 className="w-3.5 h-3.5 text-primary animate-spin" />
                      )}
                      {stage.status === 'success' && (
                        <CheckCircle className="w-3.5 h-3.5 text-green-500" />
                      )}
                      {stage.status === 'error' && (
                        <XCircle className="w-3.5 h-3.5 text-destructive" />
                      )}
                      {stage.status === 'pending' && (
                        <Clock className="w-3.5 h-3.5 text-muted-foreground" />
                      )}
                      <span className="text-xs font-semibold text-foreground">
                        {stage.name || `阶段 ${stageIndex + 1}`}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 ml-2">
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 gap-0.5">
                        <LayoutIcon className="w-2.5 h-2.5" />
                        {getLayoutLabel(stage.taskLayout)}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground">
                        {stage.tasks.length} 任务
                      </span>
                    </div>
                  </div>

                  {/* Tasks - always vertical */}
                  <div className="p-3">
                    {stage.tasks.length === 0 ? (
                      <div className="py-4 text-center text-xs text-muted-foreground">
                        暂无任务
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {stage.tasks.map((task, taskIndex) => {
                          const TaskIcon = getTaskIcon(task.type);
                          const StatusIcon = getStatusIcon(task.status);
                          const statusStyles = getStatusStyles(task.status);
                          
                          return (
                            <div key={task.id} className="flex flex-col items-center">
                              <div
                                className={cn(
                                  'w-full min-w-[80px]',
                                  'relative group rounded-md transition-all cursor-pointer border-2',
                                  statusStyles.bg,
                                  statusStyles.border,
                                  selectedTaskId === task.id && `ring-2 ${statusStyles.ring} ring-offset-2`
                                )}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onTaskSelect(task.id);
                                }}
                              >
                                <div className="px-2.5 py-2 flex items-center gap-1.5">
                                  <div className={cn('shrink-0', statusStyles.icon)}>
                                    <TaskIcon className="w-3.5 h-3.5" />
                                  </div>
                                  <span className="text-xs font-medium text-foreground truncate flex-1">
                                    {task.name || '未配置'}
                                  </span>
                                  <div className={cn('shrink-0', statusStyles.icon)}>
                                    <StatusIcon className={cn(
                                      'w-3.5 h-3.5',
                                      task.status === 'running' && 'animate-spin'
                                    )} />
                                  </div>
                                </div>
                              </div>

                              {/* Vertical arrow - only if there's a next task and layout is serial */}
                              {taskIndex < stage.tasks.length - 1 && stage.taskLayout === 'serial' && (
                                <div className="flex flex-col items-center my-1">
                                  <div className="w-px h-3 bg-muted-foreground/25" />
                                  <svg className="w-2 h-2 text-muted-foreground/25 -mt-0.5" viewBox="0 0 8 6" fill="currentColor">
                                    <polygon points="4,6 0,0 8,0" />
                                  </svg>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Connector between stages */}
                <div className="w-6 h-px bg-border mx-1" />
              </div>
            );
          })}

          {/* End */}
          <div className="flex items-center shrink-0">
            <div className="px-4 py-1.5 bg-muted text-muted-foreground text-xs font-medium rounded-full">
              结束
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
