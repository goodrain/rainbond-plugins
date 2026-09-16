import { ArrowLeft, Play, ExternalLink, Eye, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

export type EditorMode = 'view' | 'edit';

interface EditorToolbarProps {
  workflowName: string;
  onNameChange: (name: string) => void;
  onBack: () => void;
  onSave: () => void;
  onExecute: () => void;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  mode: EditorMode;
  onModeChange: (mode: EditorMode) => void;
}

export function EditorToolbar({
  workflowName,
  onNameChange,
  onBack,
  onSave,
  onExecute,
  mode,
  onModeChange,
}: EditorToolbarProps) {
  return (
    <div className="h-14 bg-card border-b border-border flex items-center justify-between px-4 shrink-0">
      {/* Left section - Back + Breadcrumb */}
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={onBack}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">流水线</span>
          <span className="text-muted-foreground">/</span>
          <Input
            value={workflowName}
            onChange={(e) => onNameChange(e.target.value)}
            className="w-48 h-8 font-medium border-transparent hover:border-input focus:border-input"
          />
          <Button variant="ghost" size="icon" className="h-6 w-6">
            <ExternalLink className="h-3 w-3" />
          </Button>
        </div>
      </div>

      {/* Center section - Mode Toggle */}
      <div className="flex items-center bg-muted/50 rounded-lg p-1">
        <button
          onClick={() => onModeChange('view')}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all',
            mode === 'view'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Eye className="w-3.5 h-3.5" />
          查看
        </button>
        <button
          onClick={() => onModeChange('edit')}
          className={cn(
            'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all',
            mode === 'edit'
              ? 'bg-background text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Pencil className="w-3.5 h-3.5" />
          编辑
        </button>
      </div>

      {/* Right section */}
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onSave}>
          保存
        </Button>
        <Button size="sm" onClick={onExecute}>
          <Play className="h-3 w-3 mr-1" />
          执行
        </Button>
      </div>
    </div>
  );
}