import { useState, useEffect } from 'react';
import { X, Rocket, Bell, UserCheck, GitBranch, Plus, Minus, Sparkles, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import type { WorkflowConfig, WorkflowNode, TaskType, WorkflowTask } from '@/types/workflow';

const APPROVAL_CHANNELS = [
  { id: 'rainbond', name: 'Rainbond 平台' },
  { id: 'feishu', name: '飞书' },
  { id: 'wecom', name: '企业微信' },
];

const MOCK_APPROVERS = [
  { id: 'user-1', name: '张三' },
  { id: 'user-2', name: '李四' },
  { id: 'user-3', name: '王五' },
  { id: 'user-4', name: '赵六' },
  { id: 'user-5', name: '钱七' },
];

// 灰度任务类型
type CanaryTaskType = 'first' | 'follow';

// 模拟域名数据
const MOCK_DOMAINS = [
  { id: 'domain-1', name: 'api.example.com' },
  { id: 'domain-2', name: 'web.example.com' },
  { id: 'domain-3', name: 'admin.example.com' },
];

// 模拟应用数据
const MOCK_APPLICATIONS = [
  { id: 'app-1', name: 'frontend-web', description: '前端Web应用' },
  { id: 'app-2', name: 'backend-api', description: '后端API服务' },
  { id: 'app-3', name: 'admin-portal', description: '管理后台' },
  { id: 'app-4', name: 'mobile-gateway', description: '移动端网关' },
];

interface ConfigPanelProps {
  node: WorkflowNode | null;
  onClose: () => void;
  onUpdate: (nodeId: string, config: WorkflowConfig) => void;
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

// 模版映射关系
const TEMPLATES = [
  { id: 'template-1', name: '微服务应用模版', defaultAppName: '微服务应用' },
  { id: 'template-2', name: '前端应用模版', defaultAppName: '前端应用' },
  { id: 'template-3', name: '数据库集群模版', defaultAppName: '数据库集群' },
];

const TEAMS = [
  { id: 'team-1', name: '开发团队' },
  { id: 'team-2', name: '测试团队' },
  { id: 'team-3', name: '生产团队' },
];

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
  const [appNameModified, setAppNameModified] = useState(false);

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
          <SelectTrigger>
            <SelectValue placeholder="选择应用模版">
              {selectedTemplate?.name}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {TEMPLATES.map((template) => (
              <SelectItem key={template.id} value={template.id}>
                {template.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          选择应用模版后将自动生成应用名称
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
          <SelectTrigger>
            <SelectValue placeholder="选择团队" />
          </SelectTrigger>
          <SelectContent>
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
  allTasks = []
}: { 
  node: WorkflowNode; 
  onConfigChange: (key: string, value: unknown) => void;
  allTasks?: WorkflowTask[];
}) {
  const canaryType: CanaryTaskType = node.config?.canaryType || 'first';
  
  // 获取所有首个灰度任务（用于非首个灰度任务选择引用）
  // 注意：灰度任务默认是 'first' 类型，如果 canaryType 未设置或为 'first' 都算首个灰度任务
  const firstCanaryTasks = allTasks.filter(
    task => task.type === 'canary' && 
            (task.config?.canaryType === 'first' || !task.config?.canaryType) && 
            task.id !== node.id
  );

  const handlePercentageChange = (delta: number) => {
    const current = node.config?.percentage || 20;
    const newValue = Math.min(100, Math.max(1, current + delta));
    onConfigChange('percentage', newValue);
  };


  // 获取选中的首个灰度任务显示名称
  const selectedFirstTask = firstCanaryTasks.find(t => t.id === node.config?.referenceTaskId);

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
          <SelectTrigger>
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
              <SelectTrigger>
                <SelectValue placeholder="选择应用" />
              </SelectTrigger>
              <SelectContent>
                {MOCK_APPLICATIONS.map((app) => (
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
              <SelectTrigger>
                <SelectValue placeholder="选择域名" />
              </SelectTrigger>
              <SelectContent>
                {MOCK_DOMAINS.map((domain) => (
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
              <SelectTrigger>
                <SelectValue placeholder="选择应用模版" />
              </SelectTrigger>
              <SelectContent>
                {TEMPLATES.map((template) => (
                  <SelectItem key={template.id} value={template.id}>
                    {template.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <Separator />

          {/* 首次灰度比例 */}
          <div className="space-y-2">
            <Label>灰度百分比</Label>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                onClick={() => handlePercentageChange(-10)}
                disabled={(node.config?.percentage || 20) <= 1}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Input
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
              value={node.config?.referenceTaskId || ''}
              onValueChange={(v) => onConfigChange('referenceTaskId', v)}
            >
              <SelectTrigger>
                <SelectValue placeholder="选择首个灰度任务">
                  {selectedFirstTask?.config?.taskName || selectedFirstTask?.name}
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
                      {task.config?.taskName || task.name}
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
            <Label>灰度百分比</Label>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon"
                className="h-8 w-8"
                onClick={() => handlePercentageChange(-10)}
                disabled={(node.config?.percentage || 60) <= 1}
              >
                <Minus className="h-4 w-4" />
              </Button>
              <Input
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
  allTasks
}: { 
  node: WorkflowNode;
  onConfigChange: (key: string, value: unknown) => void;
  allTasks: WorkflowTask[];
}) {
  // 获取所有灰度任务（用于选择要回滚的任务）
  const canaryTasks = allTasks.filter(
    task => task.type === 'canary' && task.id !== node.id
  );

  // 获取选中的灰度任务显示名称
  const selectedCanaryTask = canaryTasks.find(t => t.id === node.config?.referenceTaskId);

  return (
    <>
      <div className="space-y-2">
        <Label>选择要回滚的灰度任务</Label>
        <Select
          value={node.config?.referenceTaskId || ''}
          onValueChange={(v) => {
            const task = canaryTasks.find(t => t.id === v);
            onConfigChange('referenceTaskId', v);
            onConfigChange('referenceTaskName', task?.config?.taskName || task?.name || '');
          }}
        >
          <SelectTrigger>
            <SelectValue placeholder="选择灰度任务">
              {selectedCanaryTask ? (selectedCanaryTask.config?.taskName || selectedCanaryTask.name) : '选择灰度任务'}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {canaryTasks.length > 0 ? (
              canaryTasks.map((task) => (
                <SelectItem key={task.id} value={task.id}>
                  {task.config?.taskName || task.name}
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

export function ConfigPanel({ node, onClose, onUpdate, allTasks = [] }: ConfigPanelProps) {
  if (!node) {
    return (
      <div className="w-80 bg-card border-l border-border p-4 flex items-center justify-center">
        <p className="text-muted-foreground text-sm">选择一个节点查看配置</p>
      </div>
    );
  }

  const handleConfigChange = (key: string, value: unknown) => {
    onUpdate(node.id, { ...node.config, [key]: value });
  };

  const handleBatchConfigChange = (updates: WorkflowConfig) => {
    onUpdate(node.id, { ...node.config, ...updates });
  };

  const Icon = getTaskIcon(node.type);

  return (
    <div className="w-80 bg-card border-l border-border flex flex-col">
      <div className="p-4 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="p-1.5 rounded bg-muted">
            <Icon className="h-4 w-4 text-muted-foreground" />
          </div>
          <h3 className="font-semibold text-sm">{getTaskTypeName(node.type)}</h3>
        </div>
        <Button variant="ghost" size="icon" className="h-6 w-6" onClick={onClose}>
          <X className="h-4 w-4" />
        </Button>
      </div>

      <div className="p-4 space-y-4 overflow-auto flex-1">
        {/* Task name */}
        <div className="space-y-2">
          <Label>任务名称</Label>
          <Input
            value={node.config?.taskName || ''}
            onChange={(e) => handleConfigChange('taskName', e.target.value)}
            placeholder="输入任务名称"
          />
        </div>

        <Separator />

        {node.type === 'deploy' && (
          <DeployConfig 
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
                <SelectTrigger>
                  <SelectValue placeholder="选择通知渠道" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="dingtalk">钉钉</SelectItem>
                  <SelectItem value="feishu">飞书</SelectItem>
                  <SelectItem value="wechat">企业微信</SelectItem>
                  <SelectItem value="email">邮件</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label>通知内容</Label>
              <Textarea
                value={node.config?.content || ''}
                onChange={(e) => handleConfigChange('content', e.target.value)}
                placeholder="输入通知内容..."
                rows={4}
              />
            </div>

            <div className="space-y-2">
              <Label>接收人</Label>
              <Input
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
                <SelectTrigger>
                  <SelectValue placeholder="选择审批渠道" />
                </SelectTrigger>
                <SelectContent>
                  {APPROVAL_CHANNELS.map((channel) => (
                    <SelectItem key={channel.id} value={channel.id}>
                      {channel.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Separator />

            <div className="space-y-2">
              <Label>
                审批人 <span className="text-destructive">*</span>
              </Label>
              <div className="border rounded-md p-3 space-y-2 max-h-40 overflow-auto">
                {MOCK_APPROVERS.map((approver) => {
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
                    
                    onUpdate(node.id, updates);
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
                  value={String(node.config?.requiredCount || (node.config?.approvers || []).length)}
                  onValueChange={(v) => handleConfigChange('requiredCount', parseInt(v))}
                >
                  <SelectTrigger>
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
                  需要至少 {node.config?.requiredCount || (node.config?.approvers || []).length} 人审批通过
                </p>
              </div>
            )}

            <Separator />

            <div className="space-y-2">
              <Label>审批说明</Label>
              <Textarea
                value={node.config?.description || ''}
                onChange={(e) => handleConfigChange('description', e.target.value)}
                placeholder="输入审批说明..."
                rows={3}
              />
            </div>

            <div className="space-y-2">
              <Label>超时时间（分钟）</Label>
              <Input
                type="number"
                value={node.config?.timeout || ''}
                onChange={(e) => handleConfigChange('timeout', e.target.value)}
                placeholder="留空表示不限时"
              />
              <p className="text-xs text-muted-foreground">
                超时后自动拒绝，留空表示无限等待
              </p>
            </div>
          </>
        )}

        {node.type === 'canary' && (
          <CanaryConfig 
            node={node} 
            onConfigChange={handleConfigChange}
            allTasks={allTasks}
          />
        )}

        {node.type === 'canary-rollback' && (
          <CanaryRollbackConfig 
            node={node} 
            onConfigChange={handleConfigChange}
            allTasks={allTasks}
          />
        )}
      </div>
    </div>
  );
}
