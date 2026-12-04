import { Play, Edit, Clock, Trash2, FileCode } from 'lucide-react';
import { formatDistanceToNow, format } from 'date-fns';
import { zhCN } from 'date-fns/locale';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { StatusBadge } from './StatusBadge';
import type { Workflow } from '@/types/workflow';

interface WorkflowListProps {
  workflows: Workflow[];
  disabled?: boolean;
  writeDisabled?: boolean;
  onEdit: (workflow: Workflow) => void;
  onExecute: (workflow: Workflow) => void;
  onHistory: (workflow: Workflow) => void;
  onDelete: (workflow: Workflow) => void;
  onViewYaml: (workflow: Workflow) => void;
}

export function WorkflowList({
  workflows,
  disabled = false,
  writeDisabled = false,
  onEdit,
  onExecute,
  onHistory,
  onDelete,
  onViewYaml,
}: WorkflowListProps) {
  return (
    <div className="pipeline-table">
      <Table className="min-w-[960px] table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="w-[200px]">流水线名称</TableHead>
            <TableHead>描述</TableHead>
            <TableHead className="w-[140px]">执行状态</TableHead>
            <TableHead className="w-[140px]">最近执行时间</TableHead>
            <TableHead className="w-[140px]">创建时间</TableHead>
            <TableHead className="w-[190px] text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {workflows.map((workflow) => (
            <TableRow key={workflow.id} className="group">
              <TableCell>
                <button
                  disabled={disabled}
                  onClick={() => onEdit(workflow)}
                  className="font-medium text-primary hover:underline transition-colors text-left max-w-full truncate"
                  title={workflow.name}
                >
                  {workflow.name}
                </button>
              </TableCell>
              <TableCell>
                <span title={workflow.description} className="text-muted-foreground text-sm line-clamp-1">
                  {workflow.description || '-'}
                </span>
              </TableCell>
              <TableCell>
                <div className="space-y-1">
                  <StatusBadge status={workflow.status} />
                  <div className="text-xs text-muted-foreground">
                    执行 {workflow.executionCount} 次
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <span className="text-sm text-muted-foreground">
                  {workflow.lastExecutedAt && Number.isFinite(workflow.lastExecutedAt.getTime())
                    ? formatDistanceToNow(workflow.lastExecutedAt, {
                        addSuffix: true,
                        locale: zhCN,
                      })
                    : '-'}
                </span>
              </TableCell>
              <TableCell>
                <span className="text-sm text-muted-foreground">
                  {workflow.createdAt && Number.isFinite(workflow.createdAt.getTime()) ? format(workflow.createdAt, 'yyyy-MM-dd HH:mm') : '-'}
                </span>
              </TableCell>
              <TableCell>
                <div className="flex items-center justify-end gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={disabled || writeDisabled}
                        aria-label={`执行 ${workflow.name}`}
                        onClick={() => onExecute(workflow)}
                      >
                        <Play className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>执行</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={disabled}
                        aria-label={`编辑 ${workflow.name}`}
                        onClick={() => onEdit(workflow)}
                      >
                        <Edit className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>编辑</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={disabled}
                        aria-label={`执行历史 ${workflow.name}`}
                        onClick={() => onHistory(workflow)}
                      >
                        <Clock className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>执行历史</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        disabled={disabled}
                        aria-label={`查看 YAML ${workflow.name}`}
                        onClick={() => onViewYaml(workflow)}
                      >
                        <FileCode className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>查看 YAML</TooltipContent>
                  </Tooltip>

                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive hover:text-destructive"
                        disabled={disabled || writeDisabled}
                        aria-label={`删除 ${workflow.name}`}
                        onClick={() => onDelete(workflow)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>删除</TooltipContent>
                  </Tooltip>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
