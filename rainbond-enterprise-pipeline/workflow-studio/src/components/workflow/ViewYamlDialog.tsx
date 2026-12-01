import { Copy, Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { exportWorkflowYaml } from '@/lib/pipeline-api';
import type { Workflow } from '@/types/workflow';

interface ViewYamlDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflow: Workflow | null;
}

export function ViewYamlDialog({ open, onOpenChange, workflow }: ViewYamlDialogProps) {
  const [copied, setCopied] = useState(false);
  const [yamlContent, setYamlContent] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const workflowId = workflow?.id;

  useEffect(() => {
    if (!open || !workflowId) return;
    const controller = new AbortController();
    let active = true;
    setCopied(false);
    setYamlContent('');
    setError('');
    setLoading(true);
    exportWorkflowYaml(workflowId, { signal: controller.signal }).then((content) => {
      if (active) setYamlContent(content);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : '加载 YAML 失败');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [open, workflowId, attempt]);

  if (!workflow) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(yamlContent);
      setCopied(true);
    } catch {
      setError('无法复制，请手动选择并复制 YAML');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px] max-h-[80vh]">
        <DialogHeader>
          <div className="flex items-center justify-between pr-8">
            <DialogTitle>查看 YAML - {workflow.name}</DialogTitle>
            <Button variant="ghost" size="sm" onClick={() => void handleCopy()} disabled={loading || !yamlContent} className="h-8 gap-2">
              {copied ? <><Check className="h-4 w-4" />已复制</> : <><Copy className="h-4 w-4" />复制</>}
            </Button>
          </div>
          <DialogDescription>导出后端已保存的流水线配置</DialogDescription>
        </DialogHeader>
        {loading && <p role="status">正在加载 YAML…</p>}
        {error && <div className="space-y-2"><p role="alert" className="text-sm text-destructive">{error}</p>
          {!yamlContent && <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>重试</Button>}
        </div>}
        <ScrollArea className="h-[400px] w-full rounded-md border bg-muted/30 p-4">
          <pre className="text-sm font-mono whitespace-pre-wrap break-all">{yamlContent}</pre>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
