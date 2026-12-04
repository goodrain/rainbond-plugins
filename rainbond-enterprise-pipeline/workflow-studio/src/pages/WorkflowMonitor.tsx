import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { X, Download, Search, ChevronRight, ChevronLeft, RefreshCw } from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { AppLayout } from '@/components/layout/AppLayout';
import { StatusBadge } from '@/components/workflow/StatusBadge';
import { MonitorCanvas } from '@/components/workflow/editor/MonitorCanvas';
import { cancelWorkflowExecution, getWorkflowExecution, getWorkflowLogs, isExecutionActive } from '@/lib/pipeline-api';
import { isOperationOutcomeUnknown } from '@/lib/plugin-request';
import type { WorkflowExecution } from '@/types/workflow';

function errorLabel(reason: unknown) { return reason instanceof Error ? reason.message : '请求失败，请重试'; }
function dateLabel(value: Date | null) { return value && Number.isFinite(value.getTime()) ? format(value, 'yyyy-MM-dd HH:mm:ss') : '-'; }

export default function WorkflowMonitor() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [search] = useSearchParams();
  const executionId = search.get('execution');
  const [execution, setExecution] = useState<WorkflowExecution | null>(null);
  const [logs, setLogs] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [canvasZoom, setCanvasZoom] = useState(1);
  const [logPanelOpen, setLogPanelOpen] = useState(true);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [logSearch, setLogSearch] = useState('');
  const cancelRequest = useRef<AbortController | null>(null);
  const logDownloads = useRef(new Map<string, number>());

  useEffect(() => {
    const downloads = logDownloads.current;
    return () => {
      downloads.forEach((timer, url) => {
        window.clearTimeout(timer);
        URL.revokeObjectURL(url);
      });
      downloads.clear();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    setError(null);
    setLogsError(null);
    setExecution(null);
    setLogs('');
    if (!executionId || !id) {
      setError('缺少执行记录，请从流水线列表或执行历史选择一次真实执行');
      setLoading(false);
      return () => controller.abort();
    }
    async function refresh() {
      try {
        const current = await getWorkflowExecution(executionId!, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (current.workflowId !== id) throw new Error('该执行记录不属于当前流水线');
        if (current.id !== executionId) throw new Error('执行记录标识与请求不一致');
        setExecution(current);
        setError(null);
        try {
          const text = await getWorkflowLogs(executionId!, { signal: controller.signal });
          if (!controller.signal.aborted) { setLogs(text); setLogsError(null); }
        } catch (reason) {
          if (!controller.signal.aborted) setLogsError(errorLabel(reason));
        }
        if (!controller.signal.aborted && isExecutionActive(current)) timer = setTimeout(() => { void refresh(); }, 3000);
      } catch (reason) {
        if (!controller.signal.aborted) setError(errorLabel(reason));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void refresh();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [executionId, id, reload]);
  useEffect(() => {
    setCancelRequested(false);
    setCancelBusy(false);
    return () => { cancelRequest.current?.abort(); cancelRequest.current = null; };
  }, [executionId]);

  const stages = execution?.stages || [];
  const allTasks = stages.flatMap((stage) => stage.tasks);
  const completedTasks = allTasks.filter((task) => task.status === 'success').length;
  const progress = allTasks.length ? Math.round(completedTasks / allTasks.length * 100) : execution?.status === 'success' ? 100 : 0;
  const selectedTask = allTasks.find((task) => task.id === selectedTaskId);
  const visibleLogs = logSearch ? logs.split('\n').filter((line) => line.toLowerCase().includes(logSearch.toLowerCase())).join('\n') : logs;
  const active = execution ? isExecutionActive(execution) : false;

  async function cancel() {
    if (!executionId || !active || cancelRequest.current || cancelRequested) return;
    const controller = new AbortController();
    cancelRequest.current = controller;
    setCancelBusy(true);
    try {
      await cancelWorkflowExecution(executionId, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setCancelRequested(true);
        setReload((value) => value + 1);
        toast.success('取消请求已提交，正在确认执行状态');
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (isOperationOutcomeUnknown(reason)) {
          setCancelRequested(true);
          setReload((value) => value + 1);
          toast.message('取消请求结果尚未确认，正在读取实际执行状态');
        } else toast.error(errorLabel(reason));
      }
    } finally {
      if (cancelRequest.current === controller) cancelRequest.current = null;
      if (!controller.signal.aborted) setCancelBusy(false);
    }
  }
  function downloadLogs() {
    if (!logs || !executionId) return;
    const url = URL.createObjectURL(new Blob([logs], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${executionId.replace(/[^a-zA-Z0-9._-]/g, '_')}.log`;
    link.hidden = true;
    // Browsers may consume the URL after click() returns. Keep it available
    // briefly, then release it, or release it when this page is unmounted.
    const timer = window.setTimeout(() => {
      URL.revokeObjectURL(url);
      logDownloads.current.delete(url);
    }, 60_000);
    logDownloads.current.set(url, timer);
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  }

  return (
    <AppLayout workspace>
      <div className="h-full min-h-0 flex flex-col bg-card">
        <div className="min-h-14 bg-card border-b border-border flex flex-wrap items-center justify-between gap-3 px-4 py-2 shrink-0">
          <div><h1 className="font-semibold">{execution?.workflowName || '流水线执行监控'}</h1><span className="text-sm text-muted-foreground">执行ID: {executionId || '-'}</span></div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>开始时间: {dateLabel(execution?.startedAt || null)}</span>
            <span>耗时: {execution?.duration === null || !execution ? '-' : `${Math.floor(execution.duration)}秒`}</span>
            {execution && <StatusBadge status={execution.status} />}
            <Button aria-label="刷新执行状态" variant="ghost" size="icon" disabled={loading || cancelBusy} onClick={() => setReload((value) => value + 1)}><RefreshCw className="h-4 w-4" /></Button>
            {active && <Button variant="outline" size="sm" disabled={cancelBusy || cancelRequested} onClick={() => { void cancel(); }}>{cancelBusy || cancelRequested ? '正在取消…' : '取消执行'}</Button>}
            <Button aria-label="返回流水线列表" variant="ghost" size="icon" onClick={() => navigate('/workflows')}><X className="h-5 w-5" /></Button>
          </div>
        </div>
        {loading && !execution && <p role="status" className="p-4">正在加载执行记录…</p>}
        {error && <div role="alert" className="p-4 text-destructive flex items-center gap-3"><p>{error}</p>{executionId && <Button variant="outline" onClick={() => setReload((value) => value + 1)}>重试</Button>}</div>}
        {cancelRequested && active && <p role="status" className="p-3 text-muted-foreground">取消请求已提交或结果未确认，正在等待实际状态，请勿重复提交。</p>}
        {execution?.status === 'unknown' && <p role="status" className="p-3 text-muted-foreground">执行状态未知（{execution.phase || '-'}），自动刷新已暂停，可手动刷新。</p>}
        {execution && !error && <>
          <div className="pipeline-editor-body relative flex-1 flex overflow-hidden min-h-0">
            <div className="flex-1 relative min-w-0">{stages.length ? <MonitorCanvas stages={stages} selectedTaskId={selectedTaskId} onTaskSelect={setSelectedTaskId} zoom={canvasZoom} onZoomChange={setCanvasZoom} /> : <p className="p-4 text-muted-foreground">该执行记录暂无阶段配置</p>}</div>
            {logPanelOpen ? <div className="pipeline-config-panel">
              <div className="p-3 border-b border-border flex items-center justify-between"><h2 className="font-semibold text-sm">执行日志</h2><Button aria-label="收起执行日志" variant="ghost" size="icon" onClick={() => setLogPanelOpen(false)}><ChevronRight className="h-4 w-4" /></Button></div>
              {selectedTask && <p className="px-3 pt-2 text-xs text-muted-foreground">选中任务：{selectedTask.name}；以下为本次执行完整日志。</p>}
              <div className="p-2 border-b border-border relative"><Search className="absolute left-4 top-5 h-4 w-4 text-muted-foreground" /><Input aria-label="搜索日志" placeholder="搜索日志..." value={logSearch} onChange={(event) => setLogSearch(event.target.value)} className="pl-8 h-8" /></div>
              {logsError && <p role="alert" className="p-3 text-sm text-destructive">读取日志失败：{logsError}</p>}
              <ScrollArea className="flex-1 min-h-0"><pre className="p-3 font-mono text-xs whitespace-pre-wrap break-words">{visibleLogs || (logs ? '没有匹配的日志' : '暂无日志')}</pre></ScrollArea>
              <div className="p-2 border-t border-border"><Button variant="outline" size="sm" className="w-full" disabled={!logs} onClick={downloadLogs}><Download className="h-4 w-4 mr-2" />下载日志</Button></div>
            </div> : <Button aria-label="展开执行日志" variant="ghost" size="icon" onClick={() => setLogPanelOpen(true)}><ChevronLeft className="h-4 w-4" /></Button>}
          </div>
          <div className="h-12 bg-card border-t border-border flex items-center gap-4 px-4 shrink-0"><Progress value={progress} className="flex-1" /><span className="text-sm text-muted-foreground">成功 {completedTasks}/{allTasks.length} 个任务</span></div>
        </>}
      </div>
    </AppLayout>
  );
}
