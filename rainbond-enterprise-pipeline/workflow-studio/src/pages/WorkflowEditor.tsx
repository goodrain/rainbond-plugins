import { useState, useCallback } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { AppLayout } from '@/components/layout/AppLayout';
import { EditorToolbar, type EditorMode } from '@/components/workflow/editor/EditorToolbar';
import { FlowCanvas } from '@/components/workflow/editor/FlowCanvas';
import { ConfigPanel } from '@/components/workflow/editor/ConfigPanel';
import { ZoomControls } from '@/components/workflow/editor/ZoomControls';
import { TaskTypeDialog } from '@/components/workflow/editor/TaskTypeDialog';
import { TriggerConfigDialog } from '@/components/workflow/editor/TriggerConfigDialog';
import { StageConfigDialog } from '@/components/workflow/editor/StageConfigDialog';
import { getWorkflowStages, getWorkflowById } from '@/data/workflowData';
import type { WorkflowConfig, WorkflowStage, WorkflowTask, TaskType, WorkflowTrigger, TriggerType, StageTaskLayout } from '@/types/workflow';

export default function WorkflowEditor() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  
  // Load workflow data based on ID
  const existingWorkflow = id ? getWorkflowById(id) : undefined;
  const initialStages = id ? getWorkflowStages(id) : [];
  const initialTriggers = existingWorkflow?.triggers || [];
  
  const [workflowName, setWorkflowName] = useState(existingWorkflow?.name || '新建流水线');
  const [stages, setStages] = useState<WorkflowStage[]>(initialStages);
  const [triggers, setTriggers] = useState<WorkflowTrigger[]>(initialTriggers);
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
    const newStage: WorkflowStage = {
      id: `stage-${Date.now()}`,
      name: '',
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
  }, [pendingAddStageAfter]);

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
    
    const newTask: WorkflowTask = {
      id: `task-${Date.now()}`,
      type: taskType,
      name: taskNames[taskType],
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
  }, [pendingAddTaskStageId]);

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
              ? { ...task, config, name: config.taskName || task.name } 
              : task
          ),
        }))
      );
    },
    []
  );

  const handleAddTrigger = useCallback((type: TriggerType) => {
    const triggerNames: Record<TriggerType, string> = {
      schedule: '定时触发',
      template_version: '模版新版本',
    };
    
    const newTrigger: WorkflowTrigger = {
      id: `trigger-${Date.now()}`,
      type,
      name: triggerNames[type],
      config: {},
      enabled: true,
    };
    
    setTriggers((prev) => [...prev, newTrigger]);
    toast.success(`已添加${triggerNames[type]}`);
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
    setTriggers((prev) =>
      prev.map((t) => (t.id === updatedTrigger.id ? updatedTrigger : t))
    );
    toast.success('触发器配置已保存');
  }, []);

  const handleReorderTasks = useCallback((stageId: string, tasks: WorkflowTask[]) => {
    setStages((prev) =>
      prev.map((stage) =>
        stage.id === stageId ? { ...stage, tasks } : stage
      )
    );
  }, []);

  const handleSave = () => {
    toast.success('流水线已保存');
  };

  const handleExecute = () => {
    navigate(`/workflows/${id}/monitor`);
  };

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

  return (
    <AppLayout>
      <div className="h-full flex flex-col bg-background">
        <EditorToolbar
          workflowName={workflowName}
          onNameChange={setWorkflowName}
          onBack={() => navigate('/workflows')}
          onSave={handleSave}
          onExecute={handleExecute}
          zoom={zoom}
          onZoomChange={setZoom}
          mode={mode}
          onModeChange={setMode}
        />

        <div className="flex-1 flex overflow-hidden min-w-0">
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
              isEditMode={mode === 'edit'}
            />
            <ZoomControls zoom={zoom} onZoomChange={setZoom} />
          </div>

          {/* Config panel - shows when task selected */}
          {selectedNodeForConfig && (
            <ConfigPanel
              node={selectedNodeForConfig}
              onClose={() => setSelectedTaskId(null)}
              onUpdate={handleTaskUpdate}
              allTasks={allTasks}
            />
          )}
        </div>
      </div>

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
