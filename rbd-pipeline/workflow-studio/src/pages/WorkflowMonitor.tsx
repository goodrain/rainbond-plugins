import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { X, Download, Search, ChevronRight, ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ScrollArea } from '@/components/ui/scroll-area';
import { AppLayout } from '@/components/layout/AppLayout';
import { StatusBadge } from '@/components/workflow/StatusBadge';
import { MonitorCanvas } from '@/components/workflow/editor/MonitorCanvas';
import type { WorkflowStage } from '@/types/workflow';

// Mock execution data - 与编辑器保持一致的阶段结构
const mockStages: WorkflowStage[] = [
  {
    id: 'stage-1',
    name: '开发环境部署',
    taskLayout: 'parallel',
    status: 'success',
    tasks: [
      { id: 'task-1-1', type: 'deploy', name: '部署前端', config: {}, status: 'success' },
      { id: 'task-1-2', type: 'deploy', name: '部署后端API', config: {}, status: 'success' },
      { id: 'task-1-3', type: 'deploy', name: '部署数据库', config: {}, status: 'success' },
      { id: 'task-1-4', type: 'notification', name: '开发环境部署通知', config: {}, status: 'success' },
    ],
  },
  {
    id: 'stage-2',
    name: '测试环境部署',
    taskLayout: 'serial',
    status: 'success',
    tasks: [
      { id: 'task-2-1', type: 'approval', name: '测试负责人审批', config: {}, status: 'success' },
      { id: 'task-2-2', type: 'deploy', name: '部署前端', config: {}, status: 'success' },
      { id: 'task-2-3', type: 'deploy', name: '部署后端API', config: {}, status: 'success' },
      { id: 'task-2-4', type: 'notification', name: '测试环境通知', config: {}, status: 'success' },
    ],
  },
  {
    id: 'stage-3',
    name: '预发布环境',
    taskLayout: 'serial',
    status: 'running',
    tasks: [
      { id: 'task-3-1', type: 'approval', name: '产品经理审批', config: {}, status: 'success' },
      { id: 'task-3-2', type: 'approval', name: '技术负责人审批', config: {}, status: 'running' },
      { id: 'task-3-3', type: 'deploy', name: '部署预发布环境', config: {}, status: 'pending' },
    ],
  },
  {
    id: 'stage-4',
    name: '生产环境发布',
    taskLayout: 'serial',
    status: 'pending',
    tasks: [
      { id: 'task-4-1', type: 'approval', name: '运维总监审批', config: {}, status: 'pending' },
      { id: 'task-4-2', type: 'deploy', name: '灰度发布 10%', config: {}, status: 'pending' },
      { id: 'task-4-3', type: 'approval', name: '灰度验证确认', config: {}, status: 'pending' },
      { id: 'task-4-4', type: 'deploy', name: '全量发布', config: {}, status: 'pending' },
      { id: 'task-4-5', type: 'notification', name: '发布完成通知', config: {}, status: 'pending' },
      { id: 'task-4-6', type: 'notification', name: '钉钉群通知', config: {}, status: 'pending' },
    ],
  },
];

const mockLogs = [
  { time: '2024-01-15 14:30:00', level: 'INFO', message: '流水线开始执行' },
  { time: '2024-01-15 14:30:01', level: 'INFO', message: '[开发环境部署] 开始并行部署任务' },
  { time: '2024-01-15 14:30:05', level: 'INFO', message: '[部署前端] 部署成功' },
  { time: '2024-01-15 14:30:06', level: 'INFO', message: '[部署后端API] 部署成功' },
  { time: '2024-01-15 14:30:08', level: 'INFO', message: '[部署数据库] 部署成功' },
  { time: '2024-01-15 14:30:09', level: 'INFO', message: '[开发环境部署通知] 通知发送成功' },
  { time: '2024-01-15 14:30:10', level: 'INFO', message: '[测试环境部署] 等待审批' },
  { time: '2024-01-15 14:30:30', level: 'INFO', message: '[测试负责人审批] 审批通过' },
  { time: '2024-01-15 14:30:35', level: 'INFO', message: '[部署前端] 部署成功' },
  { time: '2024-01-15 14:30:38', level: 'INFO', message: '[部署后端API] 部署成功' },
  { time: '2024-01-15 14:30:40', level: 'INFO', message: '[测试环境通知] 通知发送成功' },
  { time: '2024-01-15 14:30:41', level: 'INFO', message: '[预发布环境] 开始并行审批' },
  { time: '2024-01-15 14:30:50', level: 'INFO', message: '[产品经理审批] 审批通过' },
  { time: '2024-01-15 14:30:51', level: 'WARN', message: '[技术负责人审批] 等待审批中...' },
];

export default function WorkflowMonitor() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [logPanelOpen, setLogPanelOpen] = useState(true);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  // Calculate progress
  const allTasks = mockStages.flatMap(s => s.tasks);
  const completedTasks = allTasks.filter(t => t.status === 'success').length;
  const runningTasks = allTasks.filter(t => t.status === 'running').length;
  const progress = Math.round(((completedTasks + runningTasks * 0.5) / allTasks.length) * 100);

  return (
    <AppLayout>
      <div className="h-full flex flex-col bg-background">
        {/* Header */}
        <div className="h-14 bg-card border-b border-border flex items-center justify-between px-4 shrink-0">
          <div className="flex items-center gap-4">
            <h1 className="font-semibold">生产环境部署</h1>
            <span className="text-sm text-muted-foreground">执行ID: exec-20240115-001</span>
          </div>
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">开始时间:</span>
              <span>2024-01-15 14:30:00</span>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">耗时:</span>
              <span className="font-mono">00:00:51</span>
            </div>
            <StatusBadge status="running" />
            <Button variant="ghost" size="icon" onClick={() => navigate('/workflows')}>
              <X className="h-5 w-5" />
            </Button>
          </div>
        </div>

        {/* Main content */}
        <div className="flex-1 flex overflow-hidden">
          {/* Canvas - 使用MonitorCanvas组件 */}
          <div className="flex-1 relative min-w-0">
            <MonitorCanvas
              stages={mockStages}
              selectedTaskId={selectedTaskId}
              onTaskSelect={setSelectedTaskId}
              zoom={zoom}
            />
          </div>

          {/* Log panel */}
          {logPanelOpen ? (
            <div className="w-80 bg-card border-l border-border flex flex-col shrink-0">
              <div className="p-4 border-b border-border flex items-center justify-between">
                <h3 className="font-semibold text-sm">执行日志</h3>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6"
                  onClick={() => setLogPanelOpen(false)}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>

              <Tabs defaultValue="global" className="flex-1 flex flex-col overflow-hidden">
                <TabsList className="w-full justify-start rounded-none border-b bg-transparent h-auto p-0 shrink-0">
                  <TabsTrigger
                    value="global"
                    className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary"
                  >
                    全局日志
                  </TabsTrigger>
                  <TabsTrigger
                    value="node"
                    className="rounded-none border-b-2 border-transparent data-[state=active]:border-primary"
                    disabled={!selectedTaskId}
                  >
                    任务日志
                  </TabsTrigger>
                </TabsList>

                <div className="p-2 border-b border-border shrink-0">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input placeholder="搜索日志..." className="pl-8 h-8" />
                  </div>
                </div>

                <TabsContent value="global" className="flex-1 m-0 overflow-hidden">
                  <ScrollArea className="h-full">
                    <div className="p-3 space-y-1 font-mono text-xs">
                      {mockLogs.map((log, index) => (
                        <div
                          key={index}
                          className={`flex gap-2 p-1.5 rounded ${
                            log.level === 'ERROR'
                              ? 'bg-destructive/10 text-destructive'
                              : log.level === 'WARN'
                              ? 'bg-yellow-500/10 text-yellow-700 dark:text-yellow-400'
                              : 'hover:bg-muted'
                          }`}
                        >
                          <span className="text-muted-foreground shrink-0">
                            {log.time.split(' ')[1]}
                          </span>
                          <span
                            className={`shrink-0 w-12 ${
                              log.level === 'ERROR'
                                ? 'text-destructive'
                                : log.level === 'WARN'
                                ? 'text-yellow-600 dark:text-yellow-400'
                                : 'text-primary'
                            }`}
                          >
                            [{log.level}]
                          </span>
                          <span className="break-all">{log.message}</span>
                        </div>
                      ))}
                    </div>
                  </ScrollArea>
                </TabsContent>

                <TabsContent value="node" className="flex-1 m-0">
                  <div className="p-4 text-sm text-muted-foreground text-center">
                    选择一个任务查看详细日志
                  </div>
                </TabsContent>
              </Tabs>

              <div className="p-2 border-t border-border shrink-0">
                <Button variant="outline" size="sm" className="w-full">
                  <Download className="h-4 w-4 mr-2" />
                  下载日志
                </Button>
              </div>
            </div>
          ) : (
            <div className="w-8 bg-card border-l border-border flex items-start justify-center pt-4 shrink-0">
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                onClick={() => setLogPanelOpen(true)}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>

        {/* Footer progress */}
        <div className="h-12 bg-card border-t border-border flex items-center gap-4 px-4 shrink-0">
          <Progress value={progress} className="flex-1" />
          <span className="text-sm text-muted-foreground">
            已完成 {completedTasks}/{allTasks.length} 个任务
          </span>
        </div>
      </div>
    </AppLayout>
  );
}
