import { useState, useCallback, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AppLayout } from '@/components/layout/AppLayout';
import { EditorToolbar, type EditorMode } from '@/components/workflow/editor/EditorToolbar';
import { FlowCanvas } from '@/components/workflow/editor/FlowCanvas';
import { ConfigPanel } from '@/components/workflow/editor/ConfigPanel';
import { TaskTypeDialog } from '@/components/workflow/editor/TaskTypeDialog';
import { TriggerConfigDialog } from '@/components/workflow/editor/TriggerConfigDialog';
import { StageConfigDialog } from '@/components/workflow/editor/StageConfigDialog';
import { getWorkflow, saveWorkflow, executeWorkflow } from '@/lib/pipeline-api';
import { Button } from '@/components/ui/button';
import { isOperationOutcomeUnknown } from '@/lib/plugin-request';
import type { Workflow, WorkflowConfig, WorkflowStage, WorkflowTask, TaskType, WorkflowTrigger, TriggerType, StageTaskLayout } from '@/types/workflow';

let editorNodeSequence = 0;
const editorNodeId = (kind: string) => `${kind}-${Date.now()}-${++editorNodeSequence}`;

export default function WorkflowEditor() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [workflowName, setWorkflowName] = useState('');
  const [stages, setStages] = useState<WorkflowStage[]>([]);
  const [triggers, setTriggers] = useState<WorkflowTrigger[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [unknownOutcome, setUnknownOutcome] = useState<'save' | 'execute' | null>(null);
  const [serverCopy, setServerCopy] = useState<Workflow | null>(null);
  const [checkingSaved, setCheckingSaved] = useState(false);
  const [checkError, setCheckError] = useState('');
  const [operation, setOperation] = useState<'save' | 'execute' | null>(null);
  const operationLock = useRef(false);
  const currentId = useRef(id);
  currentId.current = id;
  const savedContent = useRef('');
  const routeVersion = useRef(0);

  useEffect(() => {
    routeVersion.current += 1;
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setWorkflow(null);
    setError('');
    operationLock.current = false;
    setOperation(null);
    setUnknownOutcome(null);
    setServerCopy(null);
    setCheckError('');
    setCheckingSaved(false);
    if (!id) {
      setError('未指定流水线');
      setLoading(false);
      return () => controller.abort();
    }
    getWorkflow(id, { signal: controller.signal }).then((loaded) => {
      if (!active) return;
      setWorkflow(loaded);
      setWorkflowName(loaded.name);
      setStages(loaded.stages);
      setTriggers(loaded.triggers);
      setSelectedStageId(null);
      setSelectedTaskId(null);
      savedContent.current = JSON.stringify([loaded.name, loaded.stages, loaded.triggers]);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '加载流水线失败');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; routeVersion.current += 1; controller.abort(); };
  }, [id, loadAttempt]);

  const dirty = JSON.stringify([workflowName, stages, triggers]) !== savedContent.current;
  const [selectedStageId, setSelectedStageId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [mode, setMode] = useState<EditorMode>('view');
  
  // Task type dialog state
  const [taskTypeDialogOpen, setTaskTypeDialogOpen] = useState(false);
  const [pendingAddTaskStageId, setPendingAddTaskStageId] = useState<string | null>(null);
  
  // Stage config dialog state
  const [stageConfigDialogOpen, setStageConfigDialogOpen] = useState(false);
  const [pendingAddStageAfter, setPendingAddStageAfter] = useState<string | null>(null);
  
  // Trigger config dialog state
  const [triggerConfigDialogOpen, setTriggerConfigDialogOpen] = useState(false);
  const [selectedTrigger, setSelectedTrigger] = useState<WorkflowTrigger | null>(null);

  // Find selected task for config panel
  const selectedTask = selectedTaskId
    ? stages.flatMap((s) => s.tasks).find((t) => t.id === selectedTaskId)
    : null;

  // Open stage config dialog to select layout
  const handleAddStage = useCallback(() => {
    setPendingAddStageAfter(null);
    setStageConfigDialogOpen(true);
  }, []);

  const handleAddStageAt = useCallback((afterStageId: string) => {
    setPendingAddStageAfter(afterStageId);
    setStageConfigDialogOpen(true);
  }, []);

  // Actually add stage after layout is selected
  const handleStageLayoutSelect = useCallback((layout: StageTaskLayout) => {
    let number = stages.length + 1;
    while (stages.some((stage) => stage.name === `阶段 ${number}`)) number += 1;
    const newStage: WorkflowStage = {
      id: editorNodeId('stage'),
      name: `阶段 ${number}`,
      taskLayout: layout,
      tasks: [],
    };
    
    if (pendingAddStageAfter) {
      setStages((prev) => {
        const index = prev.findIndex((s) => s.id === pendingAddStageAfter);
        if (index === -1) return [...prev, newStage];
        const newStages = [...prev];
        newStages.splice(index + 1, 0, newStage);
        return newStages;
      });
    } else {
      setStages((prev) => [...prev, newStage]);
    }
    
    setSelectedStageId(newStage.id);
    setSelectedTaskId(null);
    setPendingAddStageAfter(null);
    toast.success(`已添加${layout === 'parallel' ? '并行' : '串行'}阶段`);
  }, [pendingAddStageAfter, stages]);

  // Open task type dialog instead of directly adding task
  const handleAddTaskRequest = useCallback((stageId: string) => {
    setPendingAddTaskStageId(stageId);
    setTaskTypeDialogOpen(true);
  }, []);

  // Actually add task after type is selected
  const handleTaskTypeSelect = useCallback((taskType: TaskType) => {
    if (!pendingAddTaskStageId) return;
    
    const taskNames: Record<TaskType, string> = {
      deploy: '部署',
      canary: '灰度发布',
      'canary-rollback': '灰度回滚',
      notification: '通知',
      approval: '人工审核',
    };
    
    const existingNames = new Set(stages.find((stage) => stage.id === pendingAddTaskStageId)?.tasks.map((task) => task.name));
    let name = taskNames[taskType];
    let number = 1;
    while (existingNames.has(name)) name = `${taskNames[taskType]} ${++number}`;
    const newTask: WorkflowTask = {
      id: editorNodeId('task'),
      type: taskType,
      name,
      config: {},
    };

    setStages((prev) =>
      prev.map((stage) => {
        if (stage.id !== pendingAddTaskStageId) return stage;
        return { ...stage, tasks: [...stage.tasks, newTask] };
      })
    );

    setSelectedStageId(pendingAddTaskStageId);
    setSelectedTaskId(newTask.id);
    setPendingAddTaskStageId(null);
    toast.success('已添加任务');
  }, [pendingAddTaskStageId, stages]);

  const handleDeleteTask = useCallback((stageId: string, taskId: string) => {
    setStages((prev) =>
      prev.map((stage) => {
        if (stage.id !== stageId) return stage;
        return { ...stage, tasks: stage.tasks.filter((t) => t.id !== taskId) };
      })
    );
    
    if (selectedTaskId === taskId) {
      setSelectedTaskId(null);
    }
    toast.success('已删除任务');
  }, [selectedTaskId]);

  const handleDeleteStage = useCallback((stageId: string) => {
    setStages((prev) => prev.filter((stage) => stage.id !== stageId));
    if (selectedStageId === stageId) {
      setSelectedStageId(null);
      setSelectedTaskId(null);
    }
    toast.success('已删除阶段');
  }, [selectedStageId]);

  const handleStageNameChange = useCallback((stageId: string, name: string) => {
    setStages((prev) =>
      prev.map((stage) =>
        stage.id === stageId ? { ...stage, name } : stage
      )
    );
  }, []);

  const handleTaskSelect = useCallback((stageId: string, taskId: string | null) => {
    setSelectedStageId(stageId);
    setSelectedTaskId(taskId);
  }, []);

  const handleStageSelect = useCallback((stageId: string | null) => {
    setSelectedStageId(stageId);
    if (!stageId) {
      setSelectedTaskId(null);
    }
  }, []);

  const handleTaskUpdate = useCallback(
    (taskId: string, config: WorkflowConfig) => {
      setStages((prev) =>
        prev.map((stage) => ({
          ...stage,
          tasks: stage.tasks.map((task) =>
            task.id === taskId 
              ? { ...task, config }
              : task
          ),
        }))
      );
    },
    []
  );

  const handleTaskRename = useCallback((taskId: string, name: string) => {
    setStages((previous) => previous.map((stage) => ({
      ...stage, tasks: stage.tasks.map((task) => task.id === taskId ? { ...task, name } : task),
    })));
  }, []);

  const handleAddTrigger = useCallback((type: TriggerType) => {
    const triggerNames: Record<TriggerType, string> = {
      schedule: '定时触发',
      template_version: '模版新版本',
    };

    const newTrigger: WorkflowTrigger = {
      id: editorNodeId('trigger'),
      type,
      name: triggerNames[type],
      config: {},
      enabled: true,
    };

    setSelectedTrigger(newTrigger);
    setTriggerConfigDialogOpen(true);
  }, []);

  const handleDeleteTrigger = useCallback((triggerId: string) => {
    setTriggers((prev) => prev.filter((t) => t.id !== triggerId));
    toast.success('已删除触发器');
  }, []);

  const handleConfigTrigger = useCallback((trigger: WorkflowTrigger) => {
    setSelectedTrigger(trigger);
    setTriggerConfigDialogOpen(true);
  }, []);

  const handleSaveTriggerConfig = useCallback((updatedTrigger: WorkflowTrigger) => {
    const exists = triggers.some((t) => t.id === updatedTrigger.id);
    setTriggers((prev) => (
      prev.some((t) => t.id === updatedTrigger.id)
        ? prev.map((t) => (t.id === updatedTrigger.id ? updatedTrigger : t))
        : [...prev, updatedTrigger]
    ));
    toast.success(exists ? '触发器配置已保存' : `已添加${updatedTrigger.name}`);
  }, [triggers]);

  const handleReorderTasks = useCallback((stageId: string, tasks: WorkflowTask[]) => {
    setStages((prev) =>
      prev.map((stage) =>
        stage.id === stageId ? { ...stage, tasks } : stage
      )
    );
  }, []);

  const persist = async (version: number) => {
    if (!workflow || !workflowName.trim()) throw new Error('请输入流水线名称');
    if (workflowName.trim().length > 255) throw new Error('流水线名称不能超过 255 个字符');
    for (const stage of stages) {
      if (!stage.name.trim()) throw new Error('请填写阶段名称');
      const taskNames = new Set<string>();
      for (const task of stage.tasks) {
        if (!task.name.trim()) throw new Error(`请填写阶段「${stage.name}」的任务名称`);
        if (taskNames.has(task.name.trim())) throw new Error(`阶段「${stage.name}」内的任务名称不能重复`);
        taskNames.add(task.name.trim());
      }
    }
    for (const trigger of triggers) {
      if (!trigger.enabled) continue;
      if (trigger.type === 'template_version') {
        const templateId = typeof trigger.config?.templateId === 'string' ? trigger.config.templateId.trim() : '';
        if (!templateId) {
          setSelectedTrigger(trigger);
          setTriggerConfigDialogOpen(true);
          throw new Error(`请为触发器「${trigger.name || '模版新版本'}」选择要监听的应用模版`);
        }
      } else if (trigger.type === 'schedule') {
        const cron = typeof trigger.config?.cron === 'string' ? trigger.config.cron.trim() : '';
        if (!cron || ![5, 6].includes(cron.split(/\s+/).length)) {
          setSelectedTrigger(trigger);
          setTriggerConfigDialogOpen(true);
          throw new Error(`请为触发器「${trigger.name || '定时触发'}」配置有效的 Cron 表达式`);
        }
      }
    }
    const saved = await saveWorkflow({ ...workflow, name: workflowName.trim(), stages, triggers });
    if (currentId.current !== id || routeVersion.current !== version) return null;
    setWorkflow(saved);
    setWorkflowName(saved.name);
    setStages(saved.stages);
    setTriggers(saved.triggers);
    setSelectedStageId(null);
    setSelectedTaskId(null);
    savedContent.current = JSON.stringify([saved.name, saved.stages, saved.triggers]);
    return saved;
  };

  const runOperation = async (kind: 'save' | 'execute') => {
    if (operationLock.current || loading || !workflow) return;
    operationLock.current = true;
    setOperation(kind);
    setError('');
    const version = routeVersion.current;
    let phase: 'save' | 'execute' = kind === 'save' || dirty ? 'save' : 'execute';
    let unresolved = false;
    try {
      const saved = kind === 'save' || dirty ? await persist(version) : workflow;
      if (!saved || currentId.current !== id || routeVersion.current !== version) return;
      if (kind === 'execute') {
        if (saved.stages.length === 0) throw new Error('请先添加至少一个阶段');
        phase = 'execute';
        const execution = await executeWorkflow(saved.id);
        if (currentId.current === id && routeVersion.current === version) {
          navigate(`/workflows/${encodeURIComponent(saved.id)}/monitor?execution=${encodeURIComponent(execution.id)}`);
        }
      } else {
        toast.success('流水线已保存');
      }
    } catch (cause) {
      if (currentId.current === id && routeVersion.current === version) {
        if (isOperationOutcomeUnknown(cause)) {
          unresolved = true;
          setUnknownOutcome(phase);
          setServerCopy(null);
          setError(phase === 'execute'
            ? '执行请求已发出，但结果尚未确认。请先查看执行历史，请勿重复发起执行。'
            : '保存请求已发出，但结果尚未确认。请先读取服务端已保存版本，当前编辑会保留。');
          return;
        }
        const message = cause instanceof Error ? cause.message : '操作失败，请重试';
        setError(message);
        toast.error(message);
      }
    } finally {
      if (currentId.current === id && routeVersion.current === version) {
        if (!unresolved) operationLock.current = false;
        setOperation(null);
      }
    }
  };

  const readSavedVersion = async () => {
    if (!id || checkingSaved) return;
    const version = routeVersion.current;
    setCheckingSaved(true);
    setCheckError('');
    try {
      const loaded = await getWorkflow(id);
      if (version === routeVersion.current && id === currentId.current) setServerCopy(loaded);
    } catch (cause) {
      if (version === routeVersion.current) setCheckError(cause instanceof Error ? cause.message : '读取已保存版本失败');
    } finally {
      if (version === routeVersion.current) setCheckingSaved(false);
    }
  };

  const confirmSavedVersionRead = () => {
    if (!serverCopy || unknownOutcome !== 'save') return;
    // The user has read the saved version. Keep their local edits intact and
    // use the server copy only as the baseline for the next deliberate save.
    setWorkflow(serverCopy);
    savedContent.current = JSON.stringify([serverCopy.name, serverCopy.stages, serverCopy.triggers]);
    setUnknownOutcome(null);
    setServerCopy(null);
    setError('');
    operationLock.current = false;
  };

  const leaveEditor = (path: string) => {
    if (dirty && !window.confirm('有未保存的更改，确定离开吗？')) return;
    navigate(path);
  };

  const handleBack = () => leaveEditor('/workflows');

  // Convert selected task to node format for ConfigPanel compatibility
  const selectedNodeForConfig = selectedTask
    ? {
        id: selectedTask.id,
        type: selectedTask.type,
        name: selectedTask.name,
        position: { x: 0, y: 0 },
        config: selectedTask.config,
        status: selectedTask.status,
      }
    : null;

  // Get all tasks for canary task reference
  const allTasks = stages.flatMap((s) => s.tasks);

  if (loading || !workflow) {
    return (
      <AppLayout>
        <div className="p-6 space-y-4">
          {loading ? <p role="status">正在加载流水线…</p> : <>
            <p role="alert" className="text-destructive">{error || '流水线不存在'}</p>
            <Button onClick={() => setLoadAttempt((value) => value + 1)}>重试</Button>
          </>}
          <Button variant="outline" onClick={() => navigate('/workflows')}>返回列表</Button>
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout workspace>
      <fieldset disabled={operation !== null} className={`h-full min-h-0 min-w-0 flex flex-col border-0 p-0 m-0 bg-card ${operation ? 'pointer-events-none' : ''}`} aria-busy={operation !== null}>
        <EditorToolbar
          workflowName={workflowName}
          onNameChange={setWorkflowName}
          onBack={handleBack}
          onSave={() => void runOperation('save')}
          onExecute={() => void runOperation('execute')}
          busy={operation}
          dirty={dirty}
          writeBlocked={unknownOutcome !== null}
          zoom={zoom}
          onZoomChange={setZoom}
          mode={mode}
          onModeChange={setMode}
        />

        {error && <p role="alert" className="px-4 py-2 text-sm text-destructive bg-destructive/10">{error}</p>}
        {unknownOutcome && <div className="px-4 py-2 space-y-2 border-b">
          {unknownOutcome === 'execute' ? <Button variant="outline" onClick={() => leaveEditor(`/workflows/${encodeURIComponent(workflow.id)}/history`)}>查看执行历史</Button> : <>
            <Button variant="outline" disabled={checkingSaved} onClick={() => void readSavedVersion()}>{checkingSaved ? '正在读取…' : '读取已保存版本'}</Button>
            {checkError && <p className="text-sm text-destructive">{checkError}</p>}
            {serverCopy && <div className="space-y-2"><p className="text-sm">服务端已保存：{serverCopy.name}（{serverCopy.stages.length} 个阶段，{serverCopy.triggers.length} 个触发器）。当前编辑未被替换。</p>
              <details className="text-sm"><summary className="cursor-pointer">查看服务端已保存配置</summary><pre className="mt-2 max-h-64 overflow-auto rounded border p-3 whitespace-pre-wrap">{JSON.stringify({ name: serverCopy.name, description: serverCopy.description, stages: serverCopy.stages, triggers: serverCopy.triggers }, null, 2)}</pre></details>
              <Button variant="outline" onClick={confirmSavedVersionRead}>已核对，保留当前编辑</Button>
            </div>}
          </>}
        </div>}
        <div className="pipeline-editor-body flex-1 flex overflow-hidden min-h-0 min-w-0 relative">
          {/* Canvas area */}
          <div className="flex-1 relative min-w-0">
            <FlowCanvas
              stages={stages}
              triggers={triggers}
              selectedTaskId={selectedTaskId}
              selectedStageId={selectedStageId}
              onTaskSelect={handleTaskSelect}
              onStageSelect={handleStageSelect}
              onAddStage={handleAddStage}
              onAddTask={handleAddTaskRequest}
              onDeleteTask={handleDeleteTask}
              onDeleteStage={handleDeleteStage}
              onStageNameChange={handleStageNameChange}
              onAddStageAt={handleAddStageAt}
              onAddTrigger={handleAddTrigger}
              onDeleteTrigger={handleDeleteTrigger}
              onConfigTrigger={handleConfigTrigger}
              onReorderTasks={handleReorderTasks}
              zoom={zoom}
              onZoomChange={setZoom}
              isEditMode={mode === 'edit'}
            />

          </div>

          {/* Config panel - shows when task selected */}
          {selectedNodeForConfig && (
            <ConfigPanel
              node={selectedNodeForConfig}
              onClose={() => setSelectedTaskId(null)}
              onUpdate={handleTaskUpdate}
              onRename={handleTaskRename}
              allTasks={allTasks}
            />
          )}
        </div>
      </fieldset>

      {/* Stage config dialog - select layout */}
      <StageConfigDialog
        open={stageConfigDialogOpen}
        onOpenChange={setStageConfigDialogOpen}
        onSelect={handleStageLayoutSelect}
      />

      {/* Task type selection dialog */}
      <TaskTypeDialog
        open={taskTypeDialogOpen}
        onOpenChange={setTaskTypeDialogOpen}
        onSelect={handleTaskTypeSelect}
      />

      {/* Trigger config dialog */}
      <TriggerConfigDialog
        open={triggerConfigDialogOpen}
        onOpenChange={setTriggerConfigDialogOpen}
        trigger={selectedTrigger}
        onSave={handleSaveTriggerConfig}
      />
    </AppLayout>
  );
}
