import { createContext, useContext, useState } from 'react';
import { X, Rocket, Bell, UserCheck, GitBranch, Plus, Minus, Sparkles, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { useOriginalTaskOptions, originalConfigView, referenceTask, selectedReference, taskConfigPatch, stringValue, canEditNotificationText, type OriginalTaskOptions } from './original-task-options';
import type { WorkflowConfig, WorkflowNode, TaskType, WorkflowTask } from '@/types/workflow';

const APPROVAL_CHANNELS = [
  { id: 'rainbond', name: 'Rainbond 平台', disabled: true },
  { id: 'feishu', name: '飞书', disabled: false },
  { id: 'wecom', name: '企业微信', disabled: true },
];

type CanaryTaskType = 'first' | 'follow';
const OriginalOptionsContext = createContext<OriginalTaskOptions | null>(null);
function useOptions() {
  const options = useContext(OriginalOptionsContext);
  if (!options) throw new Error('任务配置数据尚未初始化');
  return options;
}

interface ConfigPanelProps {
  node: WorkflowNode | null;
  onClose: () => void;
  onUpdate: (nodeId: string, config: WorkflowConfig) => void;
  onRename?: (nodeId: string, name: string) => void;
  allTasks?: WorkflowTask[]; // 用于获取所有灰度任务列表
}

const getTaskIcon = (type: TaskType) => {
  switch (type) {
    case 'deploy':
      return Rocket;
    case 'notification':
      return Bell;
    case 'approval':
      return UserCheck;
    case 'canary':
      return GitBranch;
    case 'canary-rollback':
      return RotateCcw;
    default:
      return Rocket;
  }
};

const getTaskTypeName = (type: TaskType) => {
  switch (type) {
    case 'deploy':
      return '部署';
    case 'notification':
      return '通知';
    case 'approval':
      return '人工审核';
    case 'canary':
      return '灰度发布';
    case 'canary-rollback':
      return '灰度回滚';
    default:
      return '未知';
  }
};

// 部署配置组件
function DeployConfig({
  node,
  onConfigChange,
  onBatchConfigChange
}: {
  node: WorkflowNode;
  onConfigChange: (key: string, value: unknown) => void;
  onBatchConfigChange: (updates: WorkflowConfig) => void;
}) {
  const options = useOptions();
  const TEMPLATES = options.templates.map(item => ({ ...item, resourceId: item.id, id: item.key }));
  const TEAMS = options.teams;
  const [appNameModified, setAppNameModified] = useState(Boolean(node.config.applicationName));

  // 当模版改变时，自动生成应用名称（如果用户未手动修改）
  const handleTemplateChange = (templateId: string) => {
    // 如果用户没有手动修改过应用名称，则自动生成
    if (!appNameModified) {
      const template = TEMPLATES.find(t => t.id === templateId);
      if (template) {
        const timestamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const generatedName = `${template.defaultAppName}-${timestamp}`;
        // 批量更新，避免状态覆盖
        onBatchConfigChange({
          templateId,
          applicationName: generatedName
        });
        return;
      }
    }
    onConfigChange('templateId', templateId);
  };

  const handleAppNameChange = (name: string) => {
    setAppNameModified(true);
    onConfigChange('applicationName', name);
  };

  const handleRegenerate = () => {
    const template = TEMPLATES.find(t => t.id === node.config?.templateId);
    if (template) {
      const timestamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const randomSuffix = Math.random().toString(36).substring(2, 6);
      const generatedName = `${template.defaultAppName}-${timestamp}-${randomSuffix}`;
      onConfigChange('applicationName', generatedName);
      setAppNameModified(false);
    }
  };

  // 获取当前选中模版的显示名称
  const selectedTemplate = TEMPLATES.find(t => t.id === node.config?.templateId);

  return (
    <>
      <div className="space-y-2">
        <Label>
          应用模版 <span className="text-destructive">*</span>
        </Label>
        <Select
          value={node.config?.templateId || ''}
          onValueChange={handleTemplateChange}
        >
          <SelectTrigger aria-label="应用模版">
            <span className="truncate">
              {selectedTemplate?.name || (node.config.templateId ? '已保存的应用模版' : (options.loadingTemplates && !TEMPLATES.length ? '正在加载应用模版…' : '选择应用模版'))}
            </span>
          </SelectTrigger>
          <SelectContent>
            {node.config.templateId && !TEMPLATES.some(item => item.id === node.config.templateId) && <SelectItem value={node.config.templateId}>已保存的应用模版</SelectItem>}
            {!TEMPLATES.length && <p className="px-2 py-2 text-sm text-muted-foreground">{options.loadingTemplates ? '正在加载应用模版…' : (options.catalogError || '暂无可用的应用模版')}</p>}
            {TEMPLATES.map((template) => (
              <SelectItem key={template.id} value={template.id}>
                {template.name}
              </SelectItem>
            ))}
            {options.loadingTemplates && TEMPLATES.length > 0 && (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">正在加载更多云端模版…</p>
            )}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {options.loadingTemplates
            ? (TEMPLATES.length ? '本地模版已就绪，正在同步云端市场模版…' : '正在加载应用模版…')
            : '选择应用模版后将自动生成应用名称'}
        </p>
      </div>

      <Separator />

      <div className="space-y-2">
        <Label>
          团队 <span className="text-destructive">*</span>
        </Label>
        <Select
          value={node.config?.team || ''}
          onValueChange={(v) => onConfigChange('team', v)}
        >
          <SelectTrigger aria-label="团队">
            <SelectValue placeholder="选择团队" />
          </SelectTrigger>
          <SelectContent>
            {node.config.team && !TEAMS.some(item => item.id === node.config.team) && <SelectItem value={node.config.team}>已保存的团队</SelectItem>}
            {!TEAMS.length && <p className="px-2 py-2 text-sm text-muted-foreground">{options.catalogError || '暂无可用的团队'}</p>}
            {TEAMS.map((team) => (
              <SelectItem key={team.id} value={team.id}>
                {team.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label>
            应用名称 <span className="text-destructive">*</span>
          </Label>
          {node.config?.templateId && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs gap-1"
              onClick={handleRegenerate}
            >
              <Sparkles className="h-3 w-3" />
              重新生成
            </Button>
          )}
        </div>
        <Input
          aria-label="应用名称"
          value={node.config?.applicationName || ''}
          onChange={(e) => handleAppNameChange(e.target.value)}
          placeholder={node.config?.templateId ? "根据模版自动生成" : "请先选择应用模版"}
          disabled={!node.config?.templateId}
        />
        <p className="text-xs text-muted-foreground">
          可手动修改自动生成的应用名称
        </p>
      </div>
    </>
  );
}

// 灰度发布配置组件 - 新设计
function CanaryConfig({
  node,
  onConfigChange,
  onBatchConfigChange,
  allTasks = []
}: {
  node: WorkflowNode;
  onConfigChange: (key: string, value: unknown) => void;
  onBatchConfigChange: (updates: WorkflowConfig) => void;
  allTasks?: WorkflowTask[];
}) {
  const options = useOptions();
  const TEMPLATES = options.templates.map(item => ({ ...item, resourceId: item.id, id: item.key }));
  const TEAMS = options.teams;
  const APPLICATIONS = options.applications;
  const DOMAINS = options.domains;
  const canaryType: CanaryTaskType = node.config?.canaryType || 'first';

  // 获取所有首个灰度任务（用于非首个灰度任务选择引用）
  // 注意：灰度任务默认是 'first' 类型，如果 canaryType 未设置或为 'first' 都算首个灰度任务
  const firstCanaryTasks = allTasks.filter(
    task => task.type === 'canary' &&
            (task.config?.canaryType === 'first' || task.config?.taskType === 'first' || (!task.config?.canaryType && !task.config?.taskType)) &&
            task.id !== node.id
  );

  const handlePercentageChange = (delta: number) => {
    const current = node.config?.percentage || 20;
    const newValue = Math.min(100, Math.max(1, current + delta));
    onConfigChange('percentage', newValue);
  };


  // 获取选中的首个灰度任务显示名称
  const selectedFirstTask = referenceTask(firstCanaryTasks, node.config);

  return (
    <>
      {/* 灰度任务类型 */}
      <div className="space-y-2">
        <Label>
          灰度任务类型 <span className="text-destructive">*</span>
        </Label>
        <Select
          value={canaryType}
          onValueChange={(v: CanaryTaskType) => onConfigChange('canaryType', v)}
        >
          <SelectTrigger aria-label="灰度任务类型">
            <SelectValue placeholder="选择灰度任务类型" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="first">首个灰度任务</SelectItem>
            <SelectItem value="follow">非首个灰度任务</SelectItem>
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {canaryType === 'first'
            ? '首个灰度任务需要配置团队、域名和应用模版'
            : '非首个灰度任务需要引用首个灰度任务'}
        </p>
      </div>

      <Separator />

      {canaryType === 'first' ? (
        // 首个灰度任务配置
        <>
          <div className="space-y-2">
            <Label>
              团队 <span className="text-destructive">*</span>
            </Label>
            <Select
              value={node.config?.team || ''}
              onValueChange={(v) => onConfigChange('team', v)}
            >
              <SelectTrigger>
                <SelectValue placeholder="选择团队" />
              </SelectTrigger>
              <SelectContent>
                {node.config.team && !TEAMS.some(item => item.id === node.config.team) && <SelectItem value={node.config.team}>已保存的团队</SelectItem>}
                {!TEAMS.length && <p className="px-2 py-2 text-sm text-muted-foreground">{options.catalogError || '暂无可用的团队'}</p>}
                {TEAMS.map((team) => (
                  <SelectItem key={team.id} value={team.id}>
                    {team.name}
                  </SelectItem>
                ))}
              </SelectContent>
          </Select>
          </div>

          <div className="space-y-2">
            <Label>
              应用 <span className="text-destructive">*</span>
            </Label>
            <Select
              value={node.config?.application || ''}
              onValueChange={(v) => onConfigChange('application', v)}
            >
              <SelectTrigger aria-label="应用">
                <SelectValue placeholder="选择应用" />
              </SelectTrigger>
              <SelectContent>
                {node.config.application && !APPLICATIONS.some(item => item.id === node.config.application) && <SelectItem value={node.config.application}>已保存的应用</SelectItem>}
                {!APPLICATIONS.length && <p className="px-2 py-2 text-sm text-muted-foreground">{options.targetError || (node.config.team ? '暂无可用的应用' : '请先选择团队')}</p>}
                {APPLICATIONS.map((app) => (
                  <SelectItem key={app.id} value={app.id}>
                    {app.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>
              域名 <span className="text-destructive">*</span>
            </Label>
            <Select
              value={node.config?.domain || ''}
              onValueChange={(v) => onConfigChange('domain', v)}
            >
              <SelectTrigger aria-label="域名">
                <SelectValue placeholder="选择域名" />
              </SelectTrigger>
              <SelectContent>
                {node.config.domain && !DOMAINS.some(item => item.id === node.config.domain) && <SelectItem value={node.config.domain}>已保存的域名</SelectItem>}
                {!DOMAINS.length && <p className="px-2 py-2 text-sm text-muted-foreground">{options.targetError || (node.config.application ? '暂无可用的域名' : '请先选择应用')}</p>}
                {DOMAINS.map((domain) => (
                  <SelectItem key={domain.id} value={domain.id}>
                    {domain.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>
              应用模版 <span className="text-destructive">*</span>
            </Label>
            <Select
              value={node.config?.templateId || ''}
              onValueChange={(v) => onConfigChange('templateId', v)}
            >
              <SelectTrigger aria-label="应用模版">
                <SelectValue placeholder={options.loadingTemplates && !TEMPLATES.length ? '正在加载应用模版…' : '选择应用模版'} />
              </SelectTrigger>
              <SelectContent>
                {node.config.templateId && !TEMPLATES.some(item => item.id === node.config.templateId) && <SelectItem value={node.config.templateId}>已保存的应用模版</SelectItem>}
                {!TEMPLATES.length && <p className="px-2 py-2 text-sm text-muted-foreground">{options.loadingTemplates ? '正在加载应用模版…' : (options.catalogError || '暂无可用的应用模版')}</p>}
                {TEMPLATES.map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {template.name}
                  </SelectItem>
                ))}
                {options.loadingTemplates && TEMPLATES.length > 0 && (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">正在加载更多云端模版…</p>
                )}
              </SelectContent>
            </Select>
            {options.loadingTemplates && (
              <p className="text-xs text-muted-foreground">
                {TEMPLATES.length ? '本地模版已就绪，正在同步云端市场模版…' : '正在加载应用模版…'}
              </p>
            )}
          </div>

          <Separator />

          {/* 首次灰度比例 */}
          <div className="space-y-2">
            <Label htmlFor="canary-percentage">灰度百分比</Label>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="减少灰度比例"
                className="h-8 w-8"
                onClick={() => handlePercentageChange(-10)}
                disabled={(node.config?.percentage || 20) <= 1}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Input
                id="canary-percentage"
                type="number"
                value={node.config?.percentage || 20}
                onChange={(e) => onConfigChange('percentage', Math.min(100, Math.max(1, parseInt(e.target.value) || 1)))}
                className="h-8 w-20 text-center"
                min={1}
                max={100}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="增加灰度比例"
                className="h-8 w-8"
                onClick={() => handlePercentageChange(10)}
                disabled={(node.config?.percentage || 20) >= 100}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              首次灰度流量比例
            </p>
          </div>
        </>
      ) : (
        // 非首个灰度任务配置
        <>
          <div className="space-y-2">
            <Label>
              选择首个灰度任务 <span className="text-destructive">*</span>
            </Label>
            <Select
              value={selectedFirstTask?.id || ''}
              onValueChange={(v) => {
                const task = firstCanaryTasks.find(item => item.id === v);
                if (task) onBatchConfigChange(selectedReference(task, { ...node.config, canaryType: 'follow' }));
              }}
            >
              <SelectTrigger aria-label="选择首个灰度任务">
                <SelectValue placeholder="选择首个灰度任务">
                  {selectedFirstTask?.name}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {firstCanaryTasks.length === 0 ? (
                  <div className="px-2 py-4 text-sm text-muted-foreground text-center">
                    暂无可选的首个灰度任务
                  </div>
                ) : (
                  firstCanaryTasks.map((task) => (
                    <SelectItem key={task.id} value={task.id}>
                      {task.name}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              引用首个灰度任务的配置
            </p>
          </div>

          <Separator />

          {/* 灰度比例 */}
          <div className="space-y-2">
            <Label htmlFor="canary-percentage">灰度百分比</Label>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="减少灰度比例"
                className="h-8 w-8"
                onClick={() => handlePercentageChange(-10)}
                disabled={(node.config?.percentage || 60) <= 1}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Input
                id="canary-percentage"
                type="number"
                value={node.config?.percentage || 60}
                onChange={(e) => onConfigChange('percentage', Math.min(100, Math.max(1, parseInt(e.target.value) || 1)))}
                className="h-8 w-20 text-center"
                min={1}
                max={100}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="增加灰度比例"
                className="h-8 w-8"
                onClick={() => handlePercentageChange(10)}
                disabled={(node.config?.percentage || 60) >= 100}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </div>
          </div>

        </>
      )}
    </>
  );
}

// 灰度回滚配置组件
function CanaryRollbackConfig({
  node,
  onConfigChange,
  onBatchConfigChange,
  allTasks
}: {
  node: WorkflowNode;
  onConfigChange: (key: string, value: unknown) => void;
  onBatchConfigChange: (updates: WorkflowConfig) => void;
  allTasks: WorkflowTask[];
}) {
  // 获取所有灰度任务（用于选择要回滚的任务）
  const canaryTasks = allTasks.filter(
    task => task.type === 'canary' && task.id !== node.id
  );

  // 获取选中的灰度任务显示名称
  const selectedCanaryTask = referenceTask(canaryTasks, node.config);

  return (
    <>
      <div className="space-y-2">
        <Label>选择要回滚的灰度任务</Label>
        <Select
          value={selectedCanaryTask?.id || ''}
          onValueChange={(v) => {
            const task = canaryTasks.find(t => t.id === v);
            if (task) onBatchConfigChange(selectedReference(task, node.config));
          }}
        >
          <SelectTrigger aria-label="选择要回滚的灰度任务">
            <SelectValue placeholder="选择灰度任务">
              {selectedCanaryTask ? (selectedCanaryTask.name) : '选择灰度任务'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {canaryTasks.length > 0 ? (
              canaryTasks.map((task) => (
                <SelectItem key={task.id} value={task.id}>
                  {task.name}
                </SelectItem>
              ))
            ) : (
              <div className="px-2 py-1.5 text-sm text-muted-foreground">
                当前流水线中暂无灰度任务
              </div>
            )}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          选择需要回滚的灰度发布任务，执行后将回滚该灰度任务的流量切换
        </p>
      </div>
    </>
  );
}

export function ConfigPanel({ node: sourceNode, onClose, onUpdate, onRename, allTasks = [] }: ConfigPanelProps) {
  const options = useOriginalTaskOptions(sourceNode);
  const node = sourceNode ? originalConfigView(sourceNode, options.templates) : null;
  const APPROVERS = options.approvers;
  if (!node) {
    return (
      <div className="w-80 bg-card border-l border-border p-4 flex items-center justify-center">
        <p className="text-muted-foreground text-sm">选择一个节点查看配置</p>
      </div>
    );
  }

  const handleConfigChange = (key: string, value: unknown) => {
    if (sourceNode) onUpdate(node.id, taskConfigPatch(sourceNode, { [key]: value }, options));
  };

  const handleBatchConfigChange = (updates: WorkflowConfig) => {
    if (sourceNode) onUpdate(node.id, taskConfigPatch(sourceNode, updates, options));
  };

  const Icon = getTaskIcon(node.type);

  return (
    <OriginalOptionsContext.Provider value={options}>
    <section aria-label="任务配置" className="pipeline-config-panel">
      <div className="px-5 py-3 border-b border-border flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded bg-muted">
            <Icon className="h-4 w-4 text-muted-foreground" />
          </div>
          <h3 className="font-semibold text-sm">{getTaskTypeName(node.type)}</h3>
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="关闭任务配置" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="p-5 space-y-5 overflow-auto flex-1 min-h-0">
        {/* Task name */}
        <div className="space-y-2">
          <Label htmlFor="task-display-name">任务名称</Label>
          <Input
            id="task-display-name"
            value={node.name}
            onChange={(e) => onRename?.(node.id, e.target.value)}
            placeholder="输入任务名称"
          />
        </div>

        <Separator />
        {(options.catalogError || options.targetError) && <p role="alert" className="text-sm text-destructive">{options.catalogError || options.targetError}</p>}

        {node.type === 'deploy' && (
          <DeployConfig
            key={node.id}
            node={node}
            onConfigChange={handleConfigChange}
            onBatchConfigChange={handleBatchConfigChange}
          />
        )}

        {node.type === 'notification' && (
          <>
            <div className="space-y-2">
              <Label>通知渠道</Label>
              <Select
                value={node.config?.channel || ''}
                onValueChange={(v) => handleConfigChange('channel', v)}
              >
                <SelectTrigger aria-label="通知渠道">
                  <SelectValue placeholder="选择通知渠道" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="dingtalk" disabled>钉钉</SelectItem>
                  <SelectItem value="feishu">飞书</SelectItem>
                  <SelectItem value="wechat" disabled>企业微信</SelectItem>
                  <SelectItem value="email" disabled>邮件</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <p className="text-xs text-muted-foreground">当前执行器支持飞书通知，其他渠道尚未实现。</p>
            <div className="space-y-2">
              <Label htmlFor="notification-content">通知内容</Label>
              <Textarea
                id="notification-content"
                disabled={sourceNode ? !canEditNotificationText(sourceNode) : false}
                value={node.config?.content || ''}
                onChange={(e) => handleConfigChange('content', e.target.value)}
                placeholder="输入通知内容..."
                rows={4}
              />
            </div>

            {sourceNode && !canEditNotificationText(sourceNode) && <p className="text-xs text-muted-foreground">已有卡片或复杂消息按原配置保留，此处不转换为普通文本。</p>}
            <div className="space-y-2">
              <Label htmlFor="notification-receivers">接收人</Label>
              <Input
                id="notification-receivers"
                value={node.config?.receivers || ''}
                onChange={(e) => handleConfigChange('receivers', e.target.value)}
                placeholder="多个接收人用逗号分隔"
              />
            </div>
          </>
        )}

        {node.type === 'approval' && (
          <>
            <div className="space-y-2">
              <Label>
                审批渠道 <span className="text-destructive">*</span>
              </Label>
              <Select
                value={node.config?.channel || ''}
                onValueChange={(v) => handleConfigChange('channel', v)}
              >
                <SelectTrigger aria-label="审批渠道">
                  <SelectValue placeholder="选择审批渠道" />
                </SelectTrigger>
                <SelectContent>
                  {APPROVAL_CHANNELS.map((channel) => (
                    <SelectItem key={channel.id} value={channel.id} disabled={channel.disabled}>
                      {channel.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <p className="text-xs text-muted-foreground">当前审批通过飞书执行，其他渠道尚未实现。</p>
            <Separator />

            <div className="space-y-2">
              <Label>
                审批人 <span className="text-destructive">*</span>
              </Label>
              <div className="border rounded-md p-3 space-y-2 max-h-40 overflow-auto">
                {!APPROVERS.length && <p className="text-sm text-muted-foreground">{options.approverError || '暂无可用审批人'}</p>}
                {(node.config.approvers || []).filter(id => !APPROVERS.some(item => item.id === id)).map(id => <p key={id} className="text-xs text-muted-foreground">已保存的审批人（保留原配置）</p>)}
                {APPROVERS.map((approver) => {
                  const selectedApprovers: string[] = node.config?.approvers || [];
                  const isChecked = selectedApprovers.includes(approver.id);

                  const handleApproverChange = (checked: boolean | 'indeterminate') => {
                    const currentApprovers: string[] = node.config?.approvers || [];
                    const newApprovers = checked === true
                      ? [...currentApprovers, approver.id]
                      : currentApprovers.filter((id) => id !== approver.id);

                    const updates: WorkflowConfig = {
                      ...node.config,
                      approvers: newApprovers
                    };

                    if (newApprovers.length <= 1) {
                      updates.requiredCount = undefined;
                    }

                    handleBatchConfigChange({ approvers: newApprovers, requiredCount: updates.requiredCount });
                  };

                  return (
                    <div key={approver.id} className="flex items-center space-x-2">
                      <Checkbox
                        id={`approver-${approver.id}`}
                        checked={isChecked}
                        onCheckedChange={handleApproverChange}
                      />
                      <label
                        htmlFor={`approver-${approver.id}`}
                        className="text-sm cursor-pointer"
                      >
                        {approver.name}
                      </label>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">
                已选择 {(node.config?.approvers || []).length} 人
              </p>
            </div>

            {(node.config?.approvers || []).length > 1 && (
              <div className="space-y-2">
                <Label>通过所需人数</Label>
                <Select
                  disabled
                  value={String(node.config?.requiredCount || (node.config?.approvers || []).length)}
                  onValueChange={(v) => handleConfigChange('requiredCount', parseInt(v))}
                >
                  <SelectTrigger aria-label="通过所需人数">
                    <SelectValue placeholder="选择通过人数" />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: (node.config?.approvers || []).length }, (_, i) => i + 1).map((num) => (
                      <SelectItem key={num} value={String(num)}>
                        {num} 人通过
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  通过规则由飞书审批流程定义控制，当前人数配置仅保留供查看。
                </p>
              </div>
            )}

            <Separator />

            <div className="space-y-2">
              <Label htmlFor="approval-description">审批说明</Label>
              <Textarea
                id="approval-description"
                value={node.config?.description || ''}
                onChange={(e) => handleConfigChange('description', e.target.value)}
                placeholder="输入审批说明..."
                rows={3}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="approval-timeout">超时时间（分钟）</Label>
              <Input
                id="approval-timeout"
                type="number"
                value={node.config?.timeout || ''}
                onChange={(e) => handleConfigChange('timeout', e.target.value)}
                placeholder="留空表示不限时"
              />
              <p className="text-xs text-muted-foreground">
                执行器默认等待 60 分钟；可设置 1 至 1440 分钟。
              </p>
            </div>
          </>
        )}

        {node.type === 'canary' && (
          <CanaryConfig
            key={node.id}
            node={node}
            onConfigChange={handleConfigChange}
            onBatchConfigChange={handleBatchConfigChange}
            allTasks={allTasks}
          />
        )}

        {node.type === 'canary-rollback' && (
          <CanaryRollbackConfig
            key={node.id}
            node={node}
            onConfigChange={handleConfigChange}
            onBatchConfigChange={handleBatchConfigChange}
            allTasks={allTasks}
          />
        )}
      </div>
    </section>
    </OriginalOptionsContext.Provider>
  );
}
