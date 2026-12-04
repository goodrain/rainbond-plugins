import { useState } from 'react';
import { X, Rocket, Bell, UserCheck, RotateCcw } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { TASK_TYPE_DEFINITIONS, TASK_CATEGORIES, type TaskType, type TaskTypeDefinition } from '@/types/workflow';

interface TaskTypeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (taskType: TaskType) => void;
}

const getTaskIcon = (type: TaskType) => {
  switch (type) {
    case 'deploy':
    case 'canary':
      return Rocket;
    case 'canary-rollback':
      return RotateCcw;
    case 'notification':
      return Bell;
    case 'approval':
      return UserCheck;
    default:
      return Rocket;
  }
};

export function TaskTypeDialog({ open, onOpenChange, onSelect }: TaskTypeDialogProps) {
  const [selectedCategory, setSelectedCategory] = useState<string>('deploy');

  const filteredTasks = TASK_TYPE_DEFINITIONS.filter(
    (task) => task.category === selectedCategory
  );

  const handleSelect = (taskType: TaskType) => {
    onSelect(taskType);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl p-0 gap-0 overflow-hidden">
        <DialogHeader className="p-4 border-b border-border">
          <DialogTitle className="text-base">选择任务</DialogTitle>
        </DialogHeader>
        
        <div className="flex min-h-[400px]">
          {/* Left sidebar - categories */}
          <div className="w-36 bg-muted/30 border-r border-border py-2">
            {TASK_CATEGORIES.map((category) => (
              <button
                key={category.id}
                onClick={() => setSelectedCategory(category.id)}
                className={cn(
                  'w-full px-4 py-2.5 text-left text-sm transition-colors',
                  selectedCategory === category.id
                    ? 'bg-primary/10 text-primary font-medium border-l-2 border-primary'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                )}
              >
                {category.name}
              </button>
            ))}
          </div>

          {/* Right content - task types */}
          <div className="flex-1 p-4 overflow-auto">
            <h3 className="text-sm font-medium text-muted-foreground mb-3">
              {TASK_CATEGORIES.find((c) => c.id === selectedCategory)?.name}
            </h3>
            
            <div className="space-y-2">
              {filteredTasks.map((task) => {
                const Icon = getTaskIcon(task.type);
                return (
                  <button
                    key={task.type}
                    onClick={() => handleSelect(task.type)}
                    className={cn(
                      'w-full text-left p-4 rounded-lg border border-border cursor-pointer',
                      'hover:border-primary/50 hover:bg-primary/5 transition-all'
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <div className="p-2 rounded-lg bg-muted shrink-0">
                        <Icon className="w-5 h-5 text-muted-foreground" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-sm">{task.name}</span>
                        </div>
                        <p className="text-sm text-muted-foreground mt-1">
                          {task.description}
                        </p>
                      </div>
                    </div>
                  </button>
                );
              })}

              {filteredTasks.length === 0 && (
                <div className="py-8 text-center text-sm text-muted-foreground">
                  该分类下暂无任务类型
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
