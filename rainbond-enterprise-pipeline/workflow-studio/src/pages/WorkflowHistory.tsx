import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Eye } from 'lucide-react';
import { format } from 'date-fns';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { AppLayout } from '@/components/layout/AppLayout';
import { StatusBadge } from '@/components/workflow/StatusBadge';
import { getWorkflow, listWorkflowExecutions } from '@/lib/pipeline-api';
import type { WorkflowExecution } from '@/types/workflow';

function dateLabel(date: Date | null) { return date && Number.isFinite(date.getTime()) ? format(date, 'yyyy-MM-dd HH:mm:ss') : '-'; }
function durationLabel(seconds: number | null) { return seconds === null ? '-' : `${Math.floor(seconds / 60)}分${Math.floor(seconds % 60)}秒`; }

export default function WorkflowHistory() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [name, setName] = useState('');
  const [executions, setExecutions] = useState<WorkflowExecution[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    if (!id) { setError('缺少流水线标识'); setLoading(false); return () => controller.abort(); }
    Promise.all([getWorkflow(id, { signal: controller.signal }), listWorkflowExecutions(id, { signal: controller.signal })]).then(([workflow, items]) => {
      if (!controller.signal.aborted) { setName(workflow.name); setExecutions(items); }
    }).catch((reason) => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '加载执行历史失败'); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, reload]);
  return (
    <AppLayout>
      <div className="pipeline-history">
        <div className="flex flex-wrap items-center gap-3 mb-5">
          <Button aria-label="返回流水线列表" variant="ghost" size="icon" onClick={() => navigate('/workflows')}><ArrowLeft className="h-5 w-5" /></Button>
          <h1 className="text-base font-semibold break-all">流水线执行历史{name ? ` - ${name}` : ''}</h1>
          <Button variant="outline" disabled={loading} onClick={() => setReload((value) => value + 1)}>刷新</Button>
        </div>
        {loading ? <p role="status">正在加载执行历史…</p> : error ? <div role="alert" className="space-y-3 text-destructive"><p>{error}</p><Button variant="outline" onClick={() => setReload((value) => value + 1)}>重试</Button></div> : executions.length === 0 ? <p className="text-muted-foreground">暂无执行记录</p> : (
          <div className="space-y-4">
            {executions.map((execution) => <Card key={execution.id} className="p-4 shadow-none rounded-md">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-6">
                  <div><div className="text-sm text-muted-foreground">执行ID</div><div className="font-mono text-sm break-all">{execution.id}</div></div>
                  <div><div className="text-sm text-muted-foreground">执行时间</div><div className="text-sm">{dateLabel(execution.startedAt || execution.createdAt)}</div></div>
                  <div><div className="text-sm text-muted-foreground">触发方式</div><div className="text-sm">{execution.triggerType === 'manual' ? '手动执行' : execution.triggerType === 'schedule' ? '定时执行' : ['template_publish', 'template_version'].includes(execution.triggerType) ? '模板发布触发' : execution.triggerType || '-'}</div></div>
                  <div><div className="text-sm text-muted-foreground">触发人</div><div className="text-sm">{execution.triggeredBy || '-'}</div></div>
                  <div><div className="text-sm text-muted-foreground">执行状态</div><StatusBadge status={execution.status} /></div>
                  <div><div className="text-sm text-muted-foreground">总耗时</div><div className="text-sm">{durationLabel(execution.duration)}</div></div>
                </div>
                <Button variant="outline" size="sm" onClick={() => navigate(`/workflows/${encodeURIComponent(id!)}/monitor?execution=${encodeURIComponent(execution.id)}`)}><Eye className="h-4 w-4 mr-2" />查看详情</Button>
              </div>
            </Card>)}
          </div>
        )}
      </div>
    </AppLayout>
  );
}
