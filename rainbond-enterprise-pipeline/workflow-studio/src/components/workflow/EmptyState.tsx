import { GitBranch, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface EmptyStateProps {
  onCreateClick: () => void;
}

export function EmptyState({ onCreateClick }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-12 px-4">
      <div className="w-14 h-14 bg-muted rounded-full flex items-center justify-center mb-4">
        <GitBranch className="w-7 h-7 text-muted-foreground" />
      </div>
      <h3 className="text-base font-semibold text-foreground mb-2">还没有流水线</h3>
      <p className="text-muted-foreground text-center max-w-md mb-4">
        创建第一个流水线来开始自动化部署，让您的部署流程更加高效
      </p>
      <Button onClick={onCreateClick}>
        <Plus className="w-4 h-4 mr-2" />
        创建流水线
      </Button>
    </div>
  );
}
