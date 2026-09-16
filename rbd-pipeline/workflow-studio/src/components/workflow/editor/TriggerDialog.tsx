import { useState } from 'react';
import { Clock, Package } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { TriggerType } from '@/types/workflow';

interface TriggerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (type: TriggerType) => void;
}

const TRIGGER_OPTIONS = [
  {
    type: 'schedule' as TriggerType,
    name: '定时触发',
    description: '按照设定的时间周期自动触发流水线',
    icon: Clock,
  },
  {
    type: 'template_version' as TriggerType,
    name: '模版新版本发布',
    description: '当应用模版发布新版本时自动触发',
    icon: Package,
  },
];

export function TriggerDialog({ open, onOpenChange, onSelect }: TriggerDialogProps) {
  const [selectedType, setSelectedType] = useState<TriggerType | null>(null);

  const handleSelect = (type: TriggerType) => {
    setSelectedType(type);
    onSelect(type);
    onOpenChange(false);
    setSelectedType(null);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>添加触发器</DialogTitle>
          <DialogDescription>
            选择触发流水线执行的方式
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-2 py-4">
          {TRIGGER_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.type}
                onClick={() => handleSelect(option.type)}
                className={cn(
                  'flex items-start gap-3 p-3 rounded-lg border text-left transition-all',
                  'hover:border-primary hover:bg-primary/5',
                  selectedType === option.type
                    ? 'border-primary bg-primary/5'
                    : 'border-border'
                )}
              >
                <div className="p-2 rounded-md bg-muted">
                  <Icon className="w-4 h-4 text-foreground" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    {option.name}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {option.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
