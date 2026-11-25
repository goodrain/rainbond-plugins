import { useState, useEffect } from 'react';
import { Clock, Package } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { WorkflowConfig, WorkflowTrigger, TriggerType } from '@/types/workflow';

interface TriggerConfigDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: WorkflowTrigger | null;
  onSave: (trigger: WorkflowTrigger) => void;
}

// Mock templates for template_version trigger
const MOCK_TEMPLATES = [
  { id: 'tpl-1', name: 'Web 应用模版' },
  { id: 'tpl-2', name: 'API 服务模版' },
  { id: 'tpl-3', name: '微服务模版' },
  { id: 'tpl-4', name: '前端应用模版' },
  { id: 'tpl-5', name: '数据处理模版' },
];

// Preset cron expressions
const CRON_PRESETS = [
  { label: '每小时', value: '0 * * * *' },
  { label: '每天 00:00', value: '0 0 * * *' },
  { label: '每天 08:00', value: '0 8 * * *' },
  { label: '每周一 09:00', value: '0 9 * * 1' },
  { label: '每月1日 00:00', value: '0 0 1 * *' },
];

export function TriggerConfigDialog({
  open,
  onOpenChange,
  trigger,
  onSave,
}: TriggerConfigDialogProps) {
  const [config, setConfig] = useState<WorkflowConfig>({});

  useEffect(() => {
    if (trigger) {
      setConfig(trigger.config || {});
    }
  }, [trigger]);

  if (!trigger) return null;

  const handleSave = () => {
    onSave({
      ...trigger,
      config,
    });
    onOpenChange(false);
  };

  const renderScheduleConfig = () => (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>快速选择</Label>
        <div className="flex flex-wrap gap-2">
          {CRON_PRESETS.map((preset) => (
            <Button
              key={preset.value}
              variant={config.cron === preset.value ? 'default' : 'outline'}
              size="sm"
              onClick={() => setConfig({ ...config, cron: preset.value })}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="cron">Cron 表达式</Label>
        <Input
          id="cron"
          placeholder="0 0 * * *"
          value={config.cron || ''}
          onChange={(e) => setConfig({ ...config, cron: e.target.value })}
          className="font-mono"
        />
        <p className="text-xs text-muted-foreground">
          格式: 分 时 日 月 周 (例: "0 8 * * 1-5" 表示工作日每天8点)
        </p>
      </div>

      {config.cron && (
        <div className="p-3 bg-muted/50 rounded-lg">
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">当前设置: </span>
            {describeCron(config.cron)}
          </p>
        </div>
      )}
    </div>
  );

  const renderTemplateVersionConfig = () => (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="template">选择模版</Label>
        <Select
          value={config.templateId || ''}
          onValueChange={(value) => {
            const template = MOCK_TEMPLATES.find((t) => t.id === value);
            setConfig({
              ...config,
              templateId: value,
              templateName: template?.name || '',
            });
          }}
        >
          <SelectTrigger>
            <SelectValue placeholder="选择要监听的模版" />
          </SelectTrigger>
          <SelectContent>
            {MOCK_TEMPLATES.map((template) => (
              <SelectItem key={template.id} value={template.id}>
                {template.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          当选择的模版发布新版本时，将自动触发此流水线
        </p>
      </div>

      {config.templateId && (
        <div className="p-3 bg-muted/50 rounded-lg">
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">已选择: </span>
            {config.templateName}
          </p>
        </div>
      )}
    </div>
  );

  const getTriggerTitle = (type: TriggerType) => {
    switch (type) {
      case 'schedule':
        return '配置定时触发';
      case 'template_version':
        return '配置模版版本触发';
      default:
        return '配置触发器';
    }
  };

  const getTriggerDescription = (type: TriggerType) => {
    switch (type) {
      case 'schedule':
        return '设置定时触发的时间规则';
      case 'template_version':
        return '选择要监听新版本的模版';
      default:
        return '配置触发器参数';
    }
  };

  const getTriggerIcon = (type: TriggerType) => {
    switch (type) {
      case 'schedule':
        return Clock;
      case 'template_version':
        return Package;
      default:
        return Clock;
    }
  };

  const Icon = getTriggerIcon(trigger.type);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-primary/10">
              <Icon className="w-5 h-5 text-primary" />
            </div>
            <div>
              <DialogTitle>{getTriggerTitle(trigger.type)}</DialogTitle>
              <DialogDescription>
                {getTriggerDescription(trigger.type)}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="py-4">
          {trigger.type === 'schedule' && renderScheduleConfig()}
          {trigger.type === 'template_version' && renderTemplateVersionConfig()}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleSave}>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Helper function to describe cron expression in Chinese
function describeCron(cron: string): string {
  const preset = CRON_PRESETS.find((p) => p.value === cron);
  if (preset) return preset.label;

  const parts = cron.split(' ');
  if (parts.length !== 5) return cron;

  const [minute, hour, day, month, weekday] = parts;

  let description = '';

  // Month
  if (month !== '*') {
    description += `${month}月`;
  }

  // Day
  if (day !== '*') {
    description += `${day}日 `;
  }

  // Weekday
  if (weekday !== '*') {
    const weekdayMap: Record<string, string> = {
      '0': '周日',
      '1': '周一',
      '2': '周二',
      '3': '周三',
      '4': '周四',
      '5': '周五',
      '6': '周六',
      '1-5': '工作日',
      '0,6': '周末',
    };
    description += weekdayMap[weekday] || `每周${weekday}`;
    description += ' ';
  } else if (day === '*' && month === '*') {
    description += '每天 ';
  }

  // Hour and minute
  if (hour === '*' && minute === '0') {
    description += '每小时';
  } else if (hour !== '*') {
    const h = hour.padStart(2, '0');
    const m = minute.padStart(2, '0');
    description += `${h}:${m}`;
  }

  return description.trim() || cron;
}
