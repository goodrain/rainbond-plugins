import { useState, useRef } from 'react';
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
import { isOperationOutcomeUnknown } from '@/lib/plugin-request';

interface CreateWorkflowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (data: { name: string; description: string }) => Promise<void> | void;
  onSubmitYaml: (yaml: string) => Promise<void> | void;
  onVerifyUnknown?: () => void;
}

export function CreateWorkflowDialog({ open, onOpenChange, onSubmit, onSubmitYaml, onVerifyUnknown }: CreateWorkflowDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [yamlContent, setYamlContent] = useState('');
  const [activeTab, setActiveTab] = useState('form');
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const [submitError, setSubmitError] = useState('');
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const outcomeUnknownRef = useRef(false);

  const submit = async (action: () => Promise<void> | void) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setSubmitError('');
    try {
      await action();
      resetForm();
      onOpenChange(false);
    } catch (cause) {
      if (isOperationOutcomeUnknown(cause)) {
        outcomeUnknownRef.current = true;
        setOutcomeUnknown(true);
        setSubmitError('请求已发出，但结果尚未确认。请先核对服务端列表，请勿重复创建或导入。');
      } else {
        setSubmitError(cause instanceof Error ? cause.message : '创建失败，请重试');
      }
    } finally {
      if (!outcomeUnknownRef.current) pendingRef.current = false;
      setPending(false);
    }
  };

  const handleFormSubmit = () => {
    if (!name.trim()) return;
    void submit(() => onSubmit({ name: name.trim(), description }));
  };

  const handleYamlSubmit = () => {
    if (!yamlContent.trim()) return;
    void submit(() => onSubmitYaml(yamlContent));
  };

  const resetForm = () => {
    setName('');
    setDescription('');
    setYamlContent('');
    setSubmitError('');
    setActiveTab('form');
  };

  const handleOpenChange = (isOpen: boolean) => {
    if (pendingRef.current && !outcomeUnknownRef.current) return;
    if (!isOpen && !outcomeUnknownRef.current) {
      resetForm();
    }
    onOpenChange(isOpen);
  };

  const exampleYaml = `name: 新建流水线
description: 请在编辑器中添加阶段和任务
triggers: []
stages: []`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>创建流水线</DialogTitle>
          <DialogDescription>
            创建一个新的流水线来自动化您的部署流程
          </DialogDescription>
        </DialogHeader>

        {submitError && <p role="alert" className="text-sm text-destructive">{submitError}</p>}
        {outcomeUnknown && <Button variant="outline" onClick={() => { onOpenChange(false); onVerifyUnknown?.(); }}>查看服务端列表</Button>}
        <fieldset disabled={pending || outcomeUnknown} className="contents">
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
                  maxLength={255}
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
              <Button onClick={handleFormSubmit} disabled={pending || outcomeUnknown || !name.trim()}>
                {pending ? '创建中…' : '创建'}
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
                  }}
                  rows={12}
                  className="font-mono text-sm"
                />
              </div>
            </div>

            <DialogFooter className="mt-6">
              <Button variant="outline" onClick={() => handleOpenChange(false)}>
                取消
              </Button>
              <Button onClick={handleYamlSubmit} disabled={pending || outcomeUnknown || !yamlContent.trim()}>
                {pending ? '创建中…' : '创建'}
              </Button>
            </DialogFooter>
          </TabsContent>
        </Tabs>
        </fieldset>
      </DialogContent>
    </Dialog>
  );
}
