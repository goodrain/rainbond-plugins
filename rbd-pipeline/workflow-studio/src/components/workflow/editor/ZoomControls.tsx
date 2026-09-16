import { Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface ZoomControlsProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
}

export function ZoomControls({ zoom, onZoomChange }: ZoomControlsProps) {
  const handleZoomOut = () => {
    onZoomChange(Math.max(0.25, zoom - 0.25));
  };

  const handleZoomIn = () => {
    onZoomChange(Math.min(2, zoom + 0.25));
  };

  return (
    <div className="absolute bottom-4 right-4 flex items-center gap-1 bg-card border border-border rounded-lg shadow-sm">
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        onClick={handleZoomOut}
        disabled={zoom <= 0.25}
      >
        <Minus className="h-4 w-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="h-8 w-8"
        onClick={handleZoomIn}
        disabled={zoom >= 2}
      >
        <Plus className="h-4 w-4" />
      </Button>
    </div>
  );
}
