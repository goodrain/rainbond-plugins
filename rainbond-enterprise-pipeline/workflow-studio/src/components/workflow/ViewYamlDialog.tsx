import { Copy, Check } from 'lucide-react';
import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { workflowToYAML } from '@/lib/workflow-yaml';
import type { Workflow } from '@/types/workflow';

interface ViewYamlDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workflow: Workflow | null;
}

export function ViewYamlDialog({ open, onOpenChange, workflow }: ViewYamlDialogProps) {
  const [copied, setCopied] = useState(false);

  if (!workflow) return null;

  const yamlContent = workflowToYAML(workflow);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(yamlContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px] max-h-[80vh]">
        <DialogHeader>
          <div className="flex items-center justify-between pr-8">
            <DialogTitle>查看 YAML - {workflow.name}</DialogTitle>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleCopy}
              className="h-8 gap-2"
            >
              {copied ? (
                <>
                  <Check className="h-4 w-4" />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="h-4 w-4" />
                  复制
                </>
              )}
            </Button>
          </div>
        </DialogHeader>

        <ScrollArea className="h-[400px] w-full rounded-md border bg-muted/30 p-4">
          <pre className="text-sm font-mono whitespace-pre-wrap break-all">
            {yamlContent}
          </pre>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
