import { Minus, Plus, Scan, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ZoomControlsProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onFit?: () => void;
  onReset?: () => void;
}

export function ZoomControls({ zoom, onZoomChange, onFit, onReset }: ZoomControlsProps) {
  return <div role="toolbar" aria-label="画布视图" className="absolute bottom-4 right-4 flex items-center gap-0.5 bg-card border border-border rounded-md shadow-sm p-1">
    <Button aria-label="缩小画布" title="缩小画布" variant="ghost" size="icon" className="h-8 w-8" onClick={() => onZoomChange(Math.max(0.25, zoom - 0.25))} disabled={zoom <= 0.25}><Minus /></Button>
    <span className="text-xs text-muted-foreground tabular-nums min-w-10 text-center" aria-live="polite">{Math.round(zoom * 100)}%</span>
    <Button aria-label="放大画布" title="放大画布" variant="ghost" size="icon" className="h-8 w-8" onClick={() => onZoomChange(Math.min(2, zoom + 0.25))} disabled={zoom >= 2}><Plus /></Button>
    {onFit && <Button aria-label="适应画布" title="适应画布" variant="ghost" size="icon" className="h-8 w-8 border-l rounded-none" onClick={onFit}><Scan /></Button>}
    {onReset && <Button aria-label="复位画布" title="复位画布（100%）" variant="ghost" size="icon" className="h-8 w-8" onClick={onReset}><RotateCcw /></Button>}
  </div>;
}
