import yaml from 'js-yaml';
import type { WorkflowConfig, Workflow, WorkflowStage, WorkflowTrigger, WorkflowTask, TriggerType, TaskType, StageTaskLayout } from '@/types/workflow';

// YAML-friendly structure for serialization
interface WorkflowYAML {
  name: string;
  description?: string;
  triggers?: TriggerYAML[];
  stages?: StageYAML[];
}

interface TriggerYAML {
  type: TriggerType;
  name?: string;
  enabled?: boolean;
  config?: WorkflowConfig;
}

interface StageYAML {
  name?: string;
  taskLayout: StageTaskLayout;
  tasks: TaskYAML[];
}

interface TaskYAML {
  type: TaskType;
  name?: string;
  config?: WorkflowConfig;
}

/**
 * Export a Workflow to YAML string
 */
export function workflowToYAML(workflow: Workflow): string {
  const yamlData: WorkflowYAML = {
    name: workflow.name,
  };

  if (workflow.description) {
    yamlData.description = workflow.description;
  }

  if (workflow.triggers && workflow.triggers.length > 0) {
    yamlData.triggers = workflow.triggers.map((trigger) => {
      const t: TriggerYAML = {
        type: trigger.type,
      };
      if (trigger.name) t.name = trigger.name;
      if (trigger.enabled !== undefined) t.enabled = trigger.enabled;
      if (trigger.config && Object.keys(trigger.config).length > 0) {
        t.config = trigger.config;
      }
      return t;
    });
  }

  if (workflow.stages && workflow.stages.length > 0) {
    yamlData.stages = workflow.stages.map((stage) => {
      const s: StageYAML = {
        taskLayout: stage.taskLayout,
        tasks: stage.tasks.map((task) => {
          const t: TaskYAML = {
            type: task.type,
          };
          if (task.name) t.name = task.name;
          if (task.config && Object.keys(task.config).length > 0) {
            t.config = task.config;
          }
          return t;
        }),
      };
      if (stage.name) s.name = stage.name;
      return s;
    });
  }

  return yaml.dump(yamlData, {
    indent: 2,
    lineWidth: -1,
    noRefs: true,
    quotingType: '"',
  });
}

/**
 * Import a Workflow from YAML string
 */
export function yamlToWorkflow(yamlString: string): Omit<Workflow, 'id' | 'status' | 'executionCount' | 'lastExecutedAt' | 'createdAt'> {
  const data = yaml.load(yamlString) as WorkflowYAML;

  if (!data || typeof data !== 'object') {
    throw new Error('Invalid YAML: expected an object');
  }

  if (!data.name || typeof data.name !== 'string') {
    throw new Error('Invalid YAML: missing required field "name"');
  }

  const triggers: WorkflowTrigger[] = (data.triggers || []).map((t, index) => ({
    id: `trigger-${Date.now()}-${index}`,
    type: t.type,
    name: t.name || getTriggerDefaultName(t.type),
    enabled: t.enabled ?? true,
    config: t.config || {},
  }));

  const stages: WorkflowStage[] = (data.stages || []).map((s, stageIndex) => ({
    id: `stage-${Date.now()}-${stageIndex}`,
    name: s.name || '',
    taskLayout: s.taskLayout || 'serial',
    tasks: (s.tasks || []).map((t, taskIndex) => ({
      id: `task-${Date.now()}-${stageIndex}-${taskIndex}`,
      type: t.type,
      name: t.name || getTaskDefaultName(t.type),
      config: t.config || {},
    })),
  }));

  return {
    name: data.name,
    description: data.description || '',
    triggers,
    stages,
  };
}

function getTriggerDefaultName(type: TriggerType): string {
  switch (type) {
    case 'schedule':
      return '定时触发';
    case 'template_version':
      return '模版新版本';
    default:
      return '触发器';
  }
}

function getTaskDefaultName(type: TaskType): string {
  switch (type) {
    case 'deploy':
      return '部署';
    case 'notification':
      return '通知';
    case 'approval':
      return '人工审核';
    default:
      return '任务';
  }
}

/**
 * Download YAML as file
 */
export function downloadWorkflowYAML(workflow: Workflow): void {
  const yamlContent = workflowToYAML(workflow);
  const blob = new Blob([yamlContent], { type: 'text/yaml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${workflow.name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')}.yaml`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Read YAML file and parse to workflow
 */
export function readWorkflowYAMLFile(file: File): Promise<Omit<Workflow, 'id' | 'status' | 'executionCount' | 'lastExecutedAt' | 'createdAt'>> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const content = e.target?.result as string;
        const workflow = yamlToWorkflow(content);
        resolve(workflow);
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsText(file);
  });
}
