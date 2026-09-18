import { useState, useRef } from 'react';
import { Plus, GripVertical, Pencil, Check, X, Trash2, Clock, Package, Zap, Settings, ArrowDown, Layers } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { WorkflowStage, WorkflowTrigger, TriggerType, StageTaskLayout, WorkflowTask } from '@/types/workflow';
import { TriggerDialog } from './TriggerDialog';
import { Badge } from '@/components/ui/badge';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

interface FlowCanvasProps {
  stages: WorkflowStage[];
  triggers: WorkflowTrigger[];
  selectedTaskId: string | null;
  selectedStageId: string | null;
  onTaskSelect: (stageId: string, taskId: string | null) => void;
  onStageSelect: (stageId: string | null) => void;
  onAddStage: () => void;
  onAddTask: (stageId: string) => void;
  onDeleteTask: (stageId: string, taskId: string) => void;
  onDeleteStage: (stageId: string) => void;
  onStageNameChange: (stageId: string, name: string) => void;
  onAddStageAt: (afterStageId: string) => void;
  onAddTrigger: (type: TriggerType) => void;
  onDeleteTrigger: (triggerId: string) => void;
  onConfigTrigger: (trigger: WorkflowTrigger) => void;
  onReorderTasks: (stageId: string, tasks: WorkflowTask[]) => void;
  zoom: number;
  isEditMode: boolean;
}

const getTriggerIcon = (type: TriggerType) => {
  switch (type) {
    case 'schedule':
      return Clock;
    case 'template_version':
      return Package;
    default:
      return Zap;
  }
};

const getTriggerName = (type: TriggerType) => {
  switch (type) {
    case 'schedule':
      return '定时触发';
    case 'template_version':
      return '模版新版本';
    default:
      return '触发器';
  }
};

const getConfigLabel = (trigger: WorkflowTrigger): string | null => {
  if (!trigger.config || Object.keys(trigger.config).length === 0) return null;
  
  switch (trigger.type) {
    case 'schedule':
      return trigger.config.cron ? `定时: ${trigger.config.cron}` : null;
    case 'template_version':
      return trigger.config.templateName || null;
    default:
      return null;
  }
};

const getLayoutIcon = (layout: StageTaskLayout) => {
  return layout === 'parallel' ? Layers : ArrowDown;
};

const getLayoutLabel = (layout: StageTaskLayout) => {
  return layout === 'parallel' ? '并行' : '串行';
};

// Sortable Task Component for serial stages
interface SortableTaskProps {
  task: WorkflowTask;
  stageId: string;
  isLastTask: boolean;
  isSerial: boolean;
  selectedTaskId: string | null;
  hoveredTaskId: string | null;
  isEditMode: boolean;
  onTaskSelect: (stageId: string, taskId: string | null) => void;
  onDeleteTask: (stageId: string, taskId: string) => void;
  setHoveredTaskId: (id: string | null) => void;
}

function SortableTask({
  task,
  stageId,
  isLastTask,
  isSerial,
  selectedTaskId,
  hoveredTaskId,
  isEditMode,
  onTaskSelect,
  onDeleteTask,
  setHoveredTaskId,
}: SortableTaskProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id, disabled: !isEditMode || !isSerial });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div ref={setNodeRef} style={style} className="flex flex-col items-center w-full">
      {/* Task card */}
      <div
        className={cn(
          'w-full min-w-[100px]',
          'relative group rounded-lg transition-all cursor-pointer border',
          isDragging && 'opacity-50 shadow-lg z-50',
          selectedTaskId === task.id
            ? 'bg-primary/5 border-primary shadow-md ring-1 ring-primary/20'
            : 'bg-background border-border hover:border-muted-foreground/50 hover:shadow-sm'
        )}
        onClick={(e) => {
          e.stopPropagation();
          onTaskSelect(stageId, task.id);
        }}
        onMouseEnter={() => setHoveredTaskId(task.id)}
        onMouseLeave={() => setHoveredTaskId(null)}
      >
        <div className="px-4 py-2.5 flex items-center gap-2">
          {/* Drag handle - only for serial mode in edit mode */}
          {isEditMode && isSerial && (
            <div
              {...attributes}
              {...listeners}
              className="cursor-grab active:cursor-grabbing p-0.5 -ml-1 text-muted-foreground/50 hover:text-muted-foreground"
            >
              <GripVertical className="w-3.5 h-3.5" />
            </div>
          )}
          <span className="text-sm font-medium text-foreground truncate flex-1 text-center">
            {task.name || '未配置'}
          </span>
        </div>
        
        {/* Delete button */}
        {isEditMode && hoveredTaskId === task.id && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onDeleteTask(stageId, task.id);
            }}
            className="absolute -top-2 -right-2 p-1 bg-destructive text-destructive-foreground rounded-full shadow-sm hover:bg-destructive/90 transition-colors"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Vertical connector - between tasks for serial, or just spacing for parallel */}
      {!isLastTask && (
        isSerial ? (
          <div className="flex flex-col items-center my-1">
            <div className="w-px h-4 bg-muted-foreground/25" />
            <svg className="w-2 h-2 text-muted-foreground/25 -mt-0.5" viewBox="0 0 8 6" fill="currentColor">
              <polygon points="4,6 0,0 8,0" />
            </svg>
          </div>
        ) : (
          <div className="h-2" />
        )
      )}
    </div>
  );
}

export function FlowCanvas({
  stages,
  triggers,
  selectedTaskId,
  selectedStageId,
  onTaskSelect,
  onStageSelect,
  onAddStage,
  onAddTask,
  onDeleteTask,
  onDeleteStage,
  onStageNameChange,
  onAddStageAt,
  onAddTrigger,
  onDeleteTrigger,
  onConfigTrigger,
  onReorderTasks,
  zoom,
  isEditMode,
}: FlowCanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [editingStageId, setEditingStageId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null);
  const [hoveredTriggerId, setHoveredTriggerId] = useState<string | null>(null);
  const [triggerDialogOpen, setTriggerDialogOpen] = useState(false);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const handleDragEnd = (event: DragEndEvent, stageId: string, tasks: WorkflowTask[]) => {
    const { active, over } = event;

    if (over && active.id !== over.id) {
      const oldIndex = tasks.findIndex((t) => t.id === active.id);
      const newIndex = tasks.findIndex((t) => t.id === over.id);
      const reorderedTasks = arrayMove(tasks, oldIndex, newIndex);
      onReorderTasks(stageId, reorderedTasks);
    }
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.hasAttribute('data-canvas-bg') || target === canvasRef.current) {
      onStageSelect(null);
      onTaskSelect('', null);
    }
  };


  const startEditingStageName = (stageId: string, currentName: string, e: React.MouseEvent) => {
    if (!isEditMode) return;
    e.stopPropagation();
    setEditingStageId(stageId);
    setEditingName(currentName);
  };

  const saveEditingStageName = (stageId: string) => {
    onStageNameChange(stageId, editingName);
    setEditingStageId(null);
  };

  const cancelEditingStageName = () => {
    setEditingStageId(null);
    setEditingName('');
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
          {/* Start node with triggers below */}
          <div className="flex flex-col items-center shrink-0">
            {/* Start button */}
            <div className="px-4 py-1.5 bg-foreground text-background text-xs font-medium rounded-full shadow-sm">
              开始
            </div>
            
            {/* Triggers area - below start */}
            {(triggers.length > 0 || isEditMode) && (
              <div className="flex flex-col items-center mt-3">
                {triggers.map((trigger) => {
                  const TriggerIcon = getTriggerIcon(trigger.type);
                  const hasConfig = trigger.config && Object.keys(trigger.config).length > 0;
                  const configLabel = getConfigLabel(trigger);
                  return (
                    <div
                      key={trigger.id}
                      className="relative mb-2"
                      onMouseEnter={() => setHoveredTriggerId(trigger.id)}
                      onMouseLeave={() => setHoveredTriggerId(null)}
                    >
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onConfigTrigger(trigger);
                        }}
                        className={cn(
                          "flex items-center gap-2 px-3 py-1.5 text-xs font-medium rounded-full shadow-sm border transition-all",
                          hasConfig
                            ? "bg-primary/10 text-primary border-primary/30 hover:bg-primary/20"
                            : "bg-accent text-accent-foreground border-border hover:bg-accent/80"
                        )}
                      >
                        <TriggerIcon className="w-3.5 h-3.5" />
                        <span>{configLabel || getTriggerName(trigger.type)}</span>
                        {!hasConfig && (
                          <Settings className="w-3 h-3 opacity-50" />
                        )}
                      </button>
                      {isEditMode && hoveredTriggerId === trigger.id && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteTrigger(trigger.id);
                          }}
                          className="absolute -top-1.5 -right-1.5 p-0.5 bg-destructive text-destructive-foreground rounded-full shadow-sm hover:bg-destructive/90 transition-colors"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
                
                {/* Add trigger button */}
                {isEditMode && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setTriggerDialogOpen(true);
                    }}
                    className={cn(
                      'flex items-center gap-1.5 px-3 py-1.5 rounded-full',
                      'border border-dashed border-muted-foreground/30 bg-background',
                      'text-muted-foreground/60 hover:text-primary hover:border-primary hover:bg-primary/5',
                      'transition-all text-xs font-medium'
                    )}
                    title="添加触发器"
                  >
                    <Plus className="w-3 h-3" />
                    <span>触发器</span>
                  </button>
                )}
              </div>
            )}
            
            <TriggerDialog
              open={triggerDialogOpen}
              onOpenChange={setTriggerDialogOpen}
              onSelect={onAddTrigger}
            />
          </div>

          {/* Connector from start to stages */}
          <div className="flex items-center shrink-0 self-start mt-1">
            <div className="w-6 h-px bg-border" />
          </div>

          {/* Stages */}
          {stages.map((stage, stageIndex) => {
            const isEditing = editingStageId === stage.id;
            const LayoutIcon = getLayoutIcon(stage.taskLayout);
            
            return (
              <div key={stage.id} className="flex items-center shrink-0">
                {/* Stage container */}
                <div
                  className={cn(
                    'relative bg-background border rounded-xl shadow-sm transition-all flex flex-col min-w-[160px]',
                    selectedStageId === stage.id
                      ? 'border-primary shadow-md'
                      : 'border-border hover:border-muted-foreground/40'
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStageSelect(stage.id);
                  }}
                >
                  {/* Stage header */}
                  <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                    <div className="flex items-center gap-2">
                      {isEditMode && (
                        <GripVertical className="w-3.5 h-3.5 text-muted-foreground/50 cursor-grab" />
                      )}
                      
                      {isEditing && isEditMode ? (
                        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            className="px-2 py-0.5 text-xs font-medium border border-primary rounded bg-background focus:outline-none focus:ring-1 focus:ring-primary/20 w-24"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') saveEditingStageName(stage.id);
                              if (e.key === 'Escape') cancelEditingStageName();
                            }}
                          />
                          <button
                            onClick={() => saveEditingStageName(stage.id)}
                            className="p-1 hover:bg-primary/10 rounded text-primary transition-colors"
                          >
                            <Check className="w-3 h-3" />
                          </button>
                          <button
                            onClick={cancelEditingStageName}
                            className="p-1 hover:bg-muted rounded text-muted-foreground transition-colors"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <div 
                          className={cn(
                            "flex items-center gap-1.5",
                            isEditMode && "cursor-pointer group"
                          )}
                          onClick={(e) => isEditMode && startEditingStageName(stage.id, stage.name || `阶段 ${stageIndex + 1}`, e)}
                        >
                          <span className="text-xs font-semibold text-foreground">
                            {stage.name || `阶段 ${stageIndex + 1}`}
                          </span>
                          {isEditMode && (
                            <Pencil className="w-3 h-3 text-muted-foreground/50 opacity-0 group-hover:opacity-100 transition-opacity" />
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 ml-2">
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 gap-0.5">
                        <LayoutIcon className="w-2.5 h-2.5" />
                        {getLayoutLabel(stage.taskLayout)}
                      </Badge>
                      <span className="text-[10px] text-muted-foreground">
                        {stage.tasks.length} 任务
                      </span>
                      {isEditMode && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteStage(stage.id);
                          }}
                          className="p-0.5 hover:bg-destructive/10 rounded text-muted-foreground/50 hover:text-destructive transition-colors"
                          title="删除阶段"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Tasks area - always vertical */}
                  <div className="p-4">
                    {stage.tasks.length === 0 ? (
                      isEditMode ? (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onAddTask(stage.id);
                          }}
                          className={cn(
                            'w-full py-8 flex flex-col items-center justify-center gap-2 rounded-lg',
                            'border-2 border-dashed border-muted-foreground/20',
                            'text-muted-foreground hover:text-primary hover:border-primary/50 hover:bg-primary/5',
                            'transition-all'
                          )}
                        >
                          <Plus className="w-5 h-5" />
                          <span className="text-xs font-medium">添加任务</span>
                        </button>
                      ) : (
                        <div className="py-6 text-center text-xs text-muted-foreground">
                          暂无任务
                        </div>
                      )
                    ) : (
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragEnd={(event) => handleDragEnd(event, stage.id, stage.tasks)}
                      >
                        <SortableContext
                          items={stage.tasks.map((t) => t.id)}
                          strategy={verticalListSortingStrategy}
                        >
                          <div className="flex flex-col items-center">
                            {stage.tasks.map((task, taskIndex) => (
                              <SortableTask
                                key={task.id}
                                task={task}
                                stageId={stage.id}
                                isLastTask={taskIndex === stage.tasks.length - 1}
                                isSerial={stage.taskLayout === 'serial'}
                                selectedTaskId={selectedTaskId}
                                hoveredTaskId={hoveredTaskId}
                                isEditMode={isEditMode}
                                onTaskSelect={onTaskSelect}
                                onDeleteTask={onDeleteTask}
                                setHoveredTaskId={setHoveredTaskId}
                              />
                            ))}

                            {/* Add task button - only in edit mode */}
                            {isEditMode && (
                              <div className="flex justify-center mt-2">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAddTask(stage.id);
                                  }}
                                  className={cn(
                                    'w-6 h-6 flex items-center justify-center rounded-full',
                                    'border border-dashed border-muted-foreground/25',
                                    'text-muted-foreground/40 hover:text-primary hover:border-primary hover:bg-primary/5',
                                    'transition-all'
                                  )}
                                  title="添加任务"
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </SortableContext>
                      </DndContext>
                    )}
                  </div>
                </div>

                {/* Add stage button between stages - only in edit mode */}
                {isEditMode ? (
                  <div className="flex items-center px-1.5">
                    <div className="w-3 h-px bg-border" />
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddStageAt(stage.id);
                      }}
                      className={cn(
                        'w-6 h-6 flex items-center justify-center rounded-full',
                        'border border-dashed border-muted-foreground/30 bg-background',
                        'text-muted-foreground/50 hover:text-primary hover:border-primary hover:bg-primary/5',
                        'transition-all'
                      )}
                      title="添加阶段"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <div className="w-3 h-px bg-border" />
                  </div>
                ) : (
                  <div className="w-6 h-px bg-border mx-1" />
                )}
              </div>
            );
          })}

          {/* Add first stage - only in edit mode */}
          {stages.length === 0 && isEditMode && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onAddStage();
              }}
              className={cn(
                'px-6 py-3 flex items-center gap-2 rounded-xl',
                'border-2 border-dashed border-muted-foreground/30 bg-background',
                'text-muted-foreground hover:text-primary hover:border-primary hover:bg-primary/5',
                'transition-all shadow-sm'
              )}
            >
              <Plus className="w-4 h-4" />
              <span className="text-xs font-medium">添加阶段</span>
            </button>
          )}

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
