import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { ArrowDown, Layers } from 'lucide-react';
import type { StageTaskLayout } from '@/types/workflow';

interface StageConfigDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (layout: StageTaskLayout) => void;
}

const LAYOUT_OPTIONS: {
  layout: StageTaskLayout;
  name: string;
  description: string;
  icon: typeof ArrowDown;
}[] = [
  {
    layout: 'serial',
    name: '串行执行',
    description: '任务依次执行，上一个完成后再执行下一个',
    icon: ArrowDown,
  },
  {
    layout: 'parallel',
    name: '并行执行',
    description: '所有任务同时开始执行，互不等待',
    icon: Layers,
  },
];

export function StageConfigDialog({
  open,
  onOpenChange,
  onSelect,
}: StageConfigDialogProps) {
  const handleSelect = (layout: StageTaskLayout) => {
    onSelect(layout);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>选择阶段类型</DialogTitle>
          <DialogDescription>
            选择阶段内任务的执行方式
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3 py-4">
          {LAYOUT_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.layout}
                onClick={() => handleSelect(option.layout)}
                className={cn(
                  'flex items-start gap-4 p-4 rounded-lg border transition-all text-left',
                  'border-border hover:border-primary hover:bg-primary/5',
                  'focus:outline-none focus:ring-2 focus:ring-primary/20'
                )}
              >
                <div className="p-2 rounded-lg bg-muted">
                  <Icon className="w-5 h-5 text-foreground" />
                </div>
                <div className="flex-1">
                  <div className="font-medium text-foreground">
                    {option.name}
                  </div>
                  <div className="text-sm text-muted-foreground mt-0.5">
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
