import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, Filter, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { AppLayout } from '@/components/layout/AppLayout';
import { WorkflowList as WorkflowListComponent } from '@/components/workflow/WorkflowList';
import { EmptyState } from '@/components/workflow/EmptyState';
import { CreateWorkflowDialog } from '@/components/workflow/CreateWorkflowDialog';
import { ViewYamlDialog } from '@/components/workflow/ViewYamlDialog';
import { createWorkflow, deleteWorkflow, executeWorkflow, importWorkflowYaml, listWorkflows } from '@/lib/pipeline-api';
import { isOperationOutcomeUnknown, OperationOutcomeUnknownError } from '@/lib/plugin-request';
import type { Workflow } from '@/types/workflow';

type UncertainOperation = { kind: 'create' | 'import' | 'execute' | 'delete'; workflowId?: string };

function message(error: unknown) { return error instanceof Error ? error.message : '请求失败，请重试'; }

export default function WorkflowListPage() {
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [viewYamlWorkflow, setViewYamlWorkflow] = useState<Workflow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Workflow | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<UncertainOperation | null>(null);
  const uncertainRef = useRef<UncertainOperation | null>(null);
  const [verified, setVerified] = useState(false);
  const [dialogCycle, setDialogCycle] = useState(0);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const checking = uncertainRef.current;
    setLoading(true);
    setError(null);
    setVerified(false);
    listWorkflows({ signal: controller.signal }).then((items) => {
      if (!controller.signal.aborted) {
        setWorkflows(items);
        if (checking && uncertainRef.current === checking) setVerified(true);
      }
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(message(reason));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [reload]);

  useEffect(() => () => operation.current?.abort(), []);

  async function mutate<T>(action: (signal: AbortSignal) => Promise<T>, onSuccess: (result: T) => void, context: UncertainOperation) {
    if (uncertainRef.current) throw new OperationOutcomeUnknownError();
    if (operation.current) throw new Error('操作正在执行，请稍后重试');
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    try {
      const result = await action(controller.signal);
      if (!controller.signal.aborted) onSuccess(result);
    } catch (reason) {
      if (!controller.signal.aborted) {
        if (isOperationOutcomeUnknown(reason)) {
          uncertainRef.current = context;
          setUncertain(context);
          setVerified(false);
          toast.message(reason.message);
        } else toast.error(message(reason));
        throw reason;
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const handleCreateWorkflow = (data: { name: string; description: string }) => mutate(
    (signal) => createWorkflow({ name: data.name.trim(), description: data.description.trim(), stages: [], triggers: [] }, { signal }),
    (workflow) => { setCreateDialogOpen(false); navigate(`/workflows/${encodeURIComponent(workflow.id)}/edit`); },
    { kind: 'create' },
  );
  const handleCreateWorkflowFromYaml = (yaml: string) => mutate(
    (signal) => importWorkflowYaml(yaml, { signal }),
    (workflow) => { setCreateDialogOpen(false); navigate(`/workflows/${encodeURIComponent(workflow.id)}/edit`); },
    { kind: 'import' },
  );
  const handleExecute = (workflow: Workflow) => {
    void mutate((signal) => executeWorkflow(workflow.id, { signal }), (execution) => {
      navigate(`/workflows/${encodeURIComponent(workflow.id)}/monitor?execution=${encodeURIComponent(execution.id)}`);
    }, { kind: 'execute', workflowId: workflow.id }).catch(() => undefined);
  };
  const handleDelete = () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    void mutate((signal) => deleteWorkflow(target.id, { signal }), () => {
      setWorkflows((items) => items.filter((item) => item.id !== target.id));
      setDeleteTarget(null);
      toast.success('流水线已删除');
    }, { kind: 'delete', workflowId: target.id }).catch(() => undefined);
  };
  const verifyList = () => { setCreateDialogOpen(false); setDeleteTarget(null); setReload((value) => value + 1); };
  const acknowledgeVerified = () => {
    if (!verified || loading || error) return;
    uncertainRef.current = null;
    setUncertain(null);
    setVerified(false);
    setCreateDialogOpen(false);
    setDeleteTarget(null);
    setDialogCycle((value) => value + 1);
  };
  const filteredWorkflows = workflows.filter((workflow) => workflow.name.toLowerCase().includes(searchQuery.toLowerCase()) && (statusFilter === 'all' || workflow.status === statusFilter));

  return (
    <AppLayout>
      <div className="pipeline-list">
        <h1 className="sr-only">流水线管理</h1>
        <div className="pipeline-list-toolbar">
          <div className="relative pipeline-search">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="搜索流水线名称..." aria-label="搜索流水线名称" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} className="pl-9" />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[160px]"><Filter className="h-4 w-4 mr-2" /><SelectValue placeholder="执行状态" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部状态</SelectItem><SelectItem value="running">运行中</SelectItem>
              <SelectItem value="success">成功</SelectItem><SelectItem value="error">失败</SelectItem><SelectItem value="pending">待执行</SelectItem>
              <SelectItem value="cancelled">已取消</SelectItem><SelectItem value="skipped">已跳过</SelectItem><SelectItem value="unknown">未知状态</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" disabled={loading || busy} onClick={() => setReload((value) => value + 1)}><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />刷新</Button>
          <Button className="pipeline-create" disabled={busy || !!uncertain || loading || !!error} onClick={() => setCreateDialogOpen(true)}><Plus className="h-4 w-4" />创建流水线</Button>
        </div>
        {uncertain && <div role="alert" className="mb-4 p-4 rounded border space-y-3">
          <p>上一次{({ create: '创建', import: '导入', execute: '执行', delete: '删除' })[uncertain.kind]}请求的结果尚未确认，请先核对服务端记录，避免重复提交。</p>
          <div className="flex flex-wrap gap-2">
            {uncertain.workflowId && <Button variant="outline" onClick={() => navigate(`/workflows/${encodeURIComponent(uncertain.workflowId!)}/history`)}>查看执行历史</Button>}
            <Button variant="outline" disabled={loading || busy} onClick={verifyList}>核对列表</Button>
            {verified && <Button onClick={acknowledgeVerified}>我已核对，继续操作</Button>}
          </div>
        </div>}
        {loading ? <p role="status">正在加载流水线…</p> : error ? <div role="alert" className="space-y-3 text-destructive"><p>加载流水线失败：{error}</p><Button variant="outline" onClick={() => setReload((value) => value + 1)}>重试</Button></div> : filteredWorkflows.length === 0 ? (
          workflows.length === 0 ? uncertain ? <p className="text-muted-foreground">暂未查到流水线，请先核对上一次提交结果。</p> : <EmptyState onCreateClick={() => setCreateDialogOpen(true)} /> : <p className="text-muted-foreground">没有符合筛选条件的流水线</p>
        ) : <WorkflowListComponent workflows={filteredWorkflows} disabled={busy} writeDisabled={!!uncertain} onEdit={(workflow) => navigate(`/workflows/${encodeURIComponent(workflow.id)}/edit`)} onExecute={handleExecute} onHistory={(workflow) => navigate(`/workflows/${encodeURIComponent(workflow.id)}/history`)} onDelete={setDeleteTarget} onViewYaml={setViewYamlWorkflow} />}
      </div>
      <CreateWorkflowDialog key={dialogCycle} onVerifyUnknown={verifyList} open={createDialogOpen} onOpenChange={setCreateDialogOpen} onSubmit={handleCreateWorkflow} onSubmitYaml={handleCreateWorkflowFromYaml} />
      <ViewYamlDialog open={!!viewYamlWorkflow} onOpenChange={(open) => { if (!open) setViewYamlWorkflow(null); }} workflow={viewYamlWorkflow} />
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open && !busy) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader><AlertDialogTitle>删除流水线</AlertDialogTitle><AlertDialogDescription>确认删除“{deleteTarget?.name}”？删除后将无法再从列表执行该流水线。</AlertDialogDescription></AlertDialogHeader>
          {uncertain && <p role="status">请求结果尚未确认，请关闭此窗口后核对列表。</p>}
          <AlertDialogFooter><Button variant="outline" disabled={busy} onClick={() => setDeleteTarget(null)}>{uncertain ? '关闭' : '取消'}</Button><Button variant="destructive" disabled={busy || !!uncertain} onClick={handleDelete}>{busy ? '正在删除…' : '确认删除'}</Button></AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppLayout>
  );
}
