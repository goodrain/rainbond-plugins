import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { yamlToWorkflow } from '@/lib/workflow-yaml';
import type { Workflow } from '@/types/workflow';

interface CreateWorkflowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: { name: string; description: string }) => void;
  onSubmitYaml: (data: Omit<Workflow, 'id' | 'status' | 'executionCount' | 'lastExecutedAt' | 'createdAt'>) => void;
}

export function CreateWorkflowDialog({ open, onOpenChange, onSubmit, onSubmitYaml }: CreateWorkflowDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [yamlContent, setYamlContent] = useState('');
  const [yamlError, setYamlError] = useState('');
  const [activeTab, setActiveTab] = useState('form');

  const handleFormSubmit = () => {
    if (!name.trim()) return;
    onSubmit({ name, description });
    resetForm();
    onOpenChange(false);
  };

  const handleYamlSubmit = () => {
    if (!yamlContent.trim()) return;
    
    try {
      const workflowData = yamlToWorkflow(yamlContent);
      onSubmitYaml(workflowData);
      resetForm();
      onOpenChange(false);
    } catch (error) {
      setYamlError(error instanceof Error ? error.message : '无效的 YAML 格式');
    }
  };

  const resetForm = () => {
    setName('');
    setDescription('');
    setYamlContent('');
    setYamlError('');
    setActiveTab('form');
  };

  const handleOpenChange = (isOpen: boolean) => {
    if (!isOpen) {
      resetForm();
    }
    onOpenChange(isOpen);
  };

  const exampleYaml = `name: 示例流水线
description: 这是一个示例流水线
triggers:
  - type: schedule
    name: 每日定时
stages:
  - name: 构建阶段
    tasks:
      - - type: deploy
          name: 部署服务`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>创建流水线</DialogTitle>
          <DialogDescription>
            创建一个新的流水线来自动化您的部署流程
          </DialogDescription>
        </DialogHeader>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="form">表单创建</TabsTrigger>
            <TabsTrigger value="yaml">YAML 创建</TabsTrigger>
          </TabsList>

          <TabsContent value="form" className="mt-4">
            <div className="grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="name">
                  流水线名称 <span className="text-destructive">*</span>
                </Label>
                <Input
                  id="name"
                  placeholder="输入流水线名称"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="grid gap-2">
                <Label htmlFor="description">描述</Label>
                <Textarea
                  id="description"
                  placeholder="描述这个流水线的用途（可选）"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                />
              </div>
            </div>

            <DialogFooter className="mt-6">
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                取消
              </Button>
              <Button onClick={handleFormSubmit} disabled={!name.trim()}>
                创建
              </Button>
            </DialogFooter>
          </TabsContent>

          <TabsContent value="yaml" className="mt-4">
            <div className="grid gap-4">
              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="yaml">
                    YAML 配置 <span className="text-destructive">*</span>
                  </Label>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-xs"
                    onClick={() => setYamlContent(exampleYaml)}
                  >
                    插入示例
                  </Button>
                </div>
                <Textarea
                  id="yaml"
                  placeholder="粘贴或输入 YAML 配置..."
                  value={yamlContent}
                  onChange={(e) => {
                    setYamlContent(e.target.value);
                    setYamlError('');
                  }}
                  rows={12}
                  className="font-mono text-sm"
                />
                {yamlError && (
                  <p className="text-sm text-destructive">{yamlError}</p>
                )}
              </div>
            </div>

            <DialogFooter className="mt-6">
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                取消
              </Button>
              <Button onClick={handleYamlSubmit} disabled={!yamlContent.trim()}>
                创建
              </Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
