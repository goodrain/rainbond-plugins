import { useState, useRef } from 'react';
import { WorkflowNodeComponent } from './WorkflowNode';
import type { WorkflowNode } from '@/types/workflow';

interface CanvasProps {
  nodes: WorkflowNode[];
  selectedNodeId: string | null;
  onNodeSelect: (nodeId: string | null) => void;
  onNodeMove: (nodeId: string, position: { x: number; y: number }) => void;
  onDrop: (nodeType: string, position: { x: number; y: number }) => void;
  zoom: number;
}

export function Canvas({
  nodes,
  selectedNodeId,
  onNodeSelect,
  onNodeMove,
  onDrop,
  zoom,
}: CanvasProps) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [draggingNodeId, setDraggingNodeId] = useState<string | null>(null);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const nodeType = e.dataTransfer.getData('nodeType');
    if (nodeType && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const x = (e.clientX - rect.left) / zoom - 100;
      const y = (e.clientY - rect.top) / zoom - 50;
      onDrop(nodeType, { x: Math.max(0, x), y: Math.max(0, y) });
    }
  };

  const handleNodeMouseDown = (e: React.MouseEvent, nodeId: string) => {
    e.stopPropagation();
    const node = nodes.find((n) => n.id === nodeId);
    if (node && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      setDragOffset({
        x: e.clientX - rect.left - node.position.x * zoom,
        y: e.clientY - rect.top - node.position.y * zoom,
      });
      setDraggingNodeId(nodeId);
      setIsDragging(true);
      onNodeSelect(nodeId);
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDragging && draggingNodeId && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      const x = (e.clientX - rect.left - dragOffset.x) / zoom;
      const y = (e.clientY - rect.top - dragOffset.y) / zoom;
      onNodeMove(draggingNodeId, { x: Math.max(0, x), y: Math.max(0, y) });
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    setDraggingNodeId(null);
  };

  const handleCanvasClick = (e: React.MouseEvent) => {
    // Only deselect if clicking directly on canvas, not on a node
    if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('canvas-inner')) {
      onNodeSelect(null);
    }
  };

  return (
    <div
      ref={canvasRef}
      className="flex-1 bg-canvas overflow-auto relative"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onClick={handleCanvasClick}
    >
      <div
        className="canvas-inner relative min-w-full min-h-full"
        style={{
          transform: `scale(${zoom})`,
          transformOrigin: 'top left',
          minWidth: '2000px',
          minHeight: '1500px',
        }}
      >
        {nodes.map((node) => (
          <WorkflowNodeComponent
            key={node.id}
            node={node}
            selected={selectedNodeId === node.id}
            onClick={() => onNodeSelect(node.id)}
            onMouseDown={(e) => handleNodeMouseDown(e, node.id)}
          />
        ))}
      </div>
    </div>
  );
}
