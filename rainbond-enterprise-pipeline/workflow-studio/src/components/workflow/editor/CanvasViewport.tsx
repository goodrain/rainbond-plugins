import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ZoomControls } from './ZoomControls';

interface CanvasViewportProps {
  children: ReactNode;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onBackgroundClick?: (event: React.MouseEvent) => void;
}

export function CanvasViewport({ children, zoom, onZoomChange, onBackgroundClick }: CanvasViewportProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!content.current) return;
    const measure = () => {
      const element = content.current!;
      setSize({ width: element.offsetWidth, height: element.offsetHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(content.current);
    measure();
    return () => observer.disconnect();
  }, []);

  const position = (scale: number) => {
    onZoomChange(scale);
    viewport.current?.scrollTo({ left: 0, top: 0 });
  };
  const fit = () => {
    if (!viewport.current || !size.width || !size.height) return;
    position(Math.max(0.25, Math.min(1, viewport.current.clientWidth / size.width, viewport.current.clientHeight / size.height)));
  };

  return <div className="absolute inset-0 pipeline-canvas">
    <div ref={viewport} role="region" aria-label="流水线画布" tabIndex={0} className="absolute inset-0 overflow-auto" onClick={onBackgroundClick}>
      <div data-canvas-bg className="relative min-w-full min-h-full overflow-hidden" style={{ width: size.width * zoom, height: size.height * zoom }}>
        <div ref={content} data-canvas-bg className="pipeline-canvas-content" style={{ transform: `scale(${zoom})` }}>{children}</div>
      </div>
    </div>
    <ZoomControls zoom={zoom} onZoomChange={onZoomChange} onFit={fit} onReset={() => position(1)} />
  </div>;
}
