import { Package, Rocket, GitFork, Clock } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface NodeType {
  type: 'template' | 'deploy' | 'condition' | 'wait';
  name: string;
  description: string;
  icon: React.ElementType;
  color: string;
}

const nodeTypes: NodeType[] = [
  {
    type: 'template',
    name: '选择应用模版',
    description: '选择要部署的应用模版（每个工作流只能选择一个）',
    icon: Package,
    color: 'border-l-node-template',
  },
  {
    type: 'deploy',
    name: '部署应用',
    description: '配置部署参数并执行部署',
    icon: Rocket,
    color: 'border-l-node-deploy',
  },
  {
    type: 'condition',
    name: '条件判断',
    description: '根据条件分支执行不同的流程',
    icon: GitFork,
    color: 'border-l-node-condition',
  },
  {
    type: 'wait',
    name: '等待/延时',
    description: '等待一段时间或满足特定条件后继续',
    icon: Clock,
    color: 'border-l-node-wait',
  },
];

interface NodePanelProps {
  onDragStart: (nodeType: NodeType['type']) => void;
}

export function NodePanel({ onDragStart }: NodePanelProps) {
  return (
    <div className="w-56 bg-card border-l border-border flex flex-col shrink-0">
      <div className="p-3 border-b border-border">
        <h3 className="font-medium text-sm">节点组件</h3>
      </div>
      <div className="p-2 space-y-2 overflow-auto flex-1">
        {nodeTypes.map((node) => (
          <Card
            key={node.type}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('nodeType', node.type);
              e.dataTransfer.effectAllowed = 'copy';
              onDragStart(node.type);
            }}
            className={cn(
              'p-2.5 cursor-grab active:cursor-grabbing hover:shadow-md transition-shadow border-l-4',
              node.color
            )}
          >
            <div className="flex items-start gap-2">
              <div className="p-1.5 rounded bg-muted shrink-0">
                <node.icon className="w-3.5 h-3.5 text-muted-foreground" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-medium text-xs">{node.name}</div>
                <div className="text-xs text-muted-foreground mt-0.5 line-clamp-2 leading-tight">
                  {node.description}
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
