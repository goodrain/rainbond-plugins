import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, Filter } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AppLayout } from '@/components/layout/AppLayout';
import { WorkflowList as WorkflowListComponent } from '@/components/workflow/WorkflowList';
import { EmptyState } from '@/components/workflow/EmptyState';
import { CreateWorkflowDialog } from '@/components/workflow/CreateWorkflowDialog';
import { ViewYamlDialog } from '@/components/workflow/ViewYamlDialog';
import { mockWorkflows as initialMockWorkflows } from '@/data/workflowData';
import type { Workflow } from '@/types/workflow';

export default function WorkflowListPage() {
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<Workflow[]>(initialMockWorkflows);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [viewYamlWorkflow, setViewYamlWorkflow] = useState<Workflow | null>(null);

  const filteredWorkflows = workflows.filter((workflow) => {
    const matchesSearch = workflow.name.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus = statusFilter === 'all' || workflow.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  const handleCreateWorkflow = (data: { name: string; description: string }) => {
    const newWorkflow: Workflow = {
      id: String(Date.now()),
      name: data.name,
      description: data.description,
      status: 'pending',
      executionCount: 0,
      lastExecutedAt: null,
      createdAt: new Date(),
      triggers: [],
      stages: [],
    };
    setWorkflows([newWorkflow, ...workflows]);
    navigate(`/workflows/${newWorkflow.id}/edit`);
  };

  const handleCreateWorkflowFromYaml = (data: Omit<Workflow, 'id' | 'status' | 'executionCount' | 'lastExecutedAt' | 'createdAt'>) => {
    const newWorkflow: Workflow = {
      id: String(Date.now()),
      ...data,
      status: 'pending',
      executionCount: 0,
      lastExecutedAt: null,
      createdAt: new Date(),
    };
    setWorkflows([newWorkflow, ...workflows]);
    navigate(`/workflows/${newWorkflow.id}/edit`);
  };

  const handleEdit = (workflow: Workflow) => {
    navigate(`/workflows/${workflow.id}/edit`);
  };

  const handleExecute = (workflow: Workflow) => {
    navigate(`/workflows/${workflow.id}/monitor`);
  };

  const handleHistory = (workflow: Workflow) => {
    navigate(`/workflows/${workflow.id}/history`);
  };

  const handleDelete = (workflow: Workflow) => {
    setWorkflows(workflows.filter((w) => w.id !== workflow.id));
  };

  const handleViewYaml = (workflow: Workflow) => {
    setViewYamlWorkflow(workflow);
  };

  return (
    <AppLayout>
      <div className="p-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <h1 className="text-2xl font-semibold">流水线管理</h1>
          <Button onClick={() => setCreateDialogOpen(true)}>
            <Plus className="h-4 w-4 mr-2" />
            创建流水线
          </Button>
        </div>

        {/* Filters */}
        <div className="flex items-center gap-4 mb-6">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="搜索流水线名称..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[160px]">
              <Filter className="h-4 w-4 mr-2" />
              <SelectValue placeholder="执行状态" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部状态</SelectItem>
              <SelectItem value="running">运行中</SelectItem>
              <SelectItem value="success">成功</SelectItem>
              <SelectItem value="error">失败</SelectItem>
              <SelectItem value="pending">未执行</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Content */}
        {filteredWorkflows.length === 0 ? (
          <EmptyState onCreateClick={() => setCreateDialogOpen(true)} />
        ) : (
          <WorkflowListComponent
            workflows={filteredWorkflows}
            onEdit={handleEdit}
            onExecute={handleExecute}
            onHistory={handleHistory}
            onDelete={handleDelete}
            onViewYaml={handleViewYaml}
          />
        )}
      </div>

      <CreateWorkflowDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        onSubmit={handleCreateWorkflow}
        onSubmitYaml={handleCreateWorkflowFromYaml}
      />

      <ViewYamlDialog
        open={!!viewYamlWorkflow}
        onOpenChange={(open) => !open && setViewYamlWorkflow(null)}
        workflow={viewYamlWorkflow}
      />
    </AppLayout>
  );
}
