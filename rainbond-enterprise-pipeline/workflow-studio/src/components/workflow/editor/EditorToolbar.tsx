import { ArrowLeft, Play, Eye, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export type EditorMode = 'view' | 'edit';

interface EditorToolbarProps {
  workflowName: string;
  busy?: 'save' | 'execute' | null;
  dirty?: boolean;
  writeBlocked?: boolean;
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
  busy = null,
  dirty = false,
  writeBlocked = false,
  onNameChange,
  onBack,
  onSave,
  onExecute,
  mode,
  onModeChange,
}: EditorToolbarProps) {
  return (
    <div className="pipeline-editor-toolbar">
      {/* Left section - Back + Breadcrumb */}
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <Button aria-label="返回流水线列表" variant="ghost" size="icon" className="shrink-0" onClick={onBack}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="flex items-center gap-2 text-sm min-w-0">
          <Input
            aria-label="流水线名称"
            maxLength={255}
            value={workflowName}
            onChange={(e) => onNameChange(e.target.value)}
            className="w-56 max-w-full min-w-0 h-9 font-semibold border-transparent hover:border-input focus:border-input"
          />
          {dirty && <span className="text-xs text-warning whitespace-nowrap">未保存</span>}
        </div>
      </div>

      {/* Center section - Mode Toggle */}
      <div className="pipeline-mode-switch flex items-center bg-muted rounded-md p-1">
        <button
          aria-pressed={mode === 'view'}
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
          aria-pressed={mode === 'edit'}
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
        <Button variant="outline" size="sm" onClick={onSave} disabled={busy !== null || writeBlocked}>
          {busy === 'save' ? '保存中…' : '保存'}
        </Button>
        <Button size="sm" onClick={onExecute} disabled={busy !== null || writeBlocked}>
          <Play className="h-3 w-3 mr-1" />
          {busy === 'execute' ? '执行中…' : '执行'}
        </Button>
      </div>
    </div>
  );
}