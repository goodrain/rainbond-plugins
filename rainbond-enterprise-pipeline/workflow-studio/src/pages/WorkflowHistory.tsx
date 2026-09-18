import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Eye } from 'lucide-react';
import { format } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { AppLayout } from '@/components/layout/AppLayout';
import { StatusBadge } from '@/components/workflow/StatusBadge';
import type { WorkflowExecution } from '@/types/workflow';

// Mock data
const mockExecutions: WorkflowExecution[] = [
  {
    id: 'exec-001',
    workflowId: '1',
    workflowName: '生产环境部署',
    status: 'success',
    triggerType: 'manual',
    triggeredBy: '张三',
    startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
    completedAt: new Date(Date.now() - 2 * 60 * 60 * 1000 + 5 * 60 * 1000),
    duration: 300,
    nodeStatuses: {},
  },
  {
    id: 'exec-002',
    workflowId: '1',
    workflowName: '生产环境部署',
    status: 'error',
    triggerType: 'template_publish',
    triggeredBy: '系统',
    startedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
    completedAt: new Date(Date.now() - 24 * 60 * 60 * 1000 + 2 * 60 * 1000),
    duration: 120,
    nodeStatuses: {},
  },
  {
    id: 'exec-003',
    workflowId: '1',
    workflowName: '生产环境部署',
    status: 'success',
    triggerType: 'manual',
    triggeredBy: '李四',
    startedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    completedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000 + 4 * 60 * 1000),
    duration: 240,
    nodeStatuses: {},
  },
];

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}分${secs}秒`;
}

export default function WorkflowHistory() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();

  return (
    <AppLayout>
      <div className="p-6">
        {/* Header */}
        <div className="flex items-center gap-4 mb-6">
          <Button variant="ghost" size="icon" onClick={() => navigate('/workflows')}>
            <ArrowLeft className="h-5 w-5" />
          </Button>
          <h1 className="text-2xl font-semibold">流水线执行历史 - 生产环境部署</h1>
        </div>

        {/* History list */}
        <div className="space-y-4">
          {mockExecutions.map((execution) => (
            <Card key={execution.id} className="p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-6">
                  <div>
                    <div className="text-sm text-muted-foreground">执行ID</div>
                    <div className="font-mono text-sm">{execution.id}</div>
                  </div>
                  <div>
                    <div className="text-sm text-muted-foreground">执行时间</div>
                    <div className="text-sm">
                      {format(execution.startedAt, 'yyyy-MM-dd HH:mm:ss')}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-muted-foreground">触发方式</div>
                    <div className="text-sm">
                      {execution.triggerType === 'manual' ? '手动执行' : '模版发布触发'}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm text-muted-foreground">触发人</div>
                    <div className="text-sm">{execution.triggeredBy}</div>
                  </div>
                  <div>
                    <div className="text-sm text-muted-foreground">执行状态</div>
                    <StatusBadge status={execution.status} />
                  </div>
                  <div>
                    <div className="text-sm text-muted-foreground">总耗时</div>
                    <div className="text-sm">
                      {execution.duration ? formatDuration(execution.duration) : '-'}
                    </div>
                  </div>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(`/workflows/${id}/monitor?execution=${execution.id}`)}
                >
                  <Eye className="h-4 w-4 mr-2" />
                  查看详情
                </Button>
              </div>
            </Card>
          ))}
        </div>
      </div>
    </AppLayout>
  );
}
