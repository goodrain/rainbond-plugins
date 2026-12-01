import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import type { WorkflowConfig, WorkflowNode, WorkflowTask } from '@/types/workflow';

interface ConfigPanelProps {
  node: WorkflowNode | null;
  onClose: () => void;
  onUpdate: (nodeId: string, config: WorkflowConfig) => void;
  onRename?: (nodeId: string, name: string) => void;
  allTasks?: WorkflowTask[];
}

const taskNames = { deploy: '部署', notification: '通知', approval: '人工审核', canary: '灰度发布', 'canary-rollback': '灰度回滚' };
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const record = (value: unknown): WorkflowConfig => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as WorkflowConfig : {};
const stringList = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export function ConfigPanel({ node, onClose, onUpdate, onRename }: ConfigPanelProps) {
  if (!node) return <div className="w-80 bg-card border-l border-border p-4">选择任务以配置参数</div>;
  const config = node.config || {};
  const update = (key: string, value: unknown) => onUpdate(node.id, { ...config, [key]: value });
  const field = (key: string, label: string, options: { placeholder?: string; number?: boolean; min?: number; max?: number; value?: unknown; onChange?: (value: string) => void; multiline?: boolean } = {}) => {
    const id = `${node.id}-${key}`;
    const change = options.onChange || ((value: string) => update(key, options.number ? (value === '' ? undefined : Number(value)) : value));
    const props = { id, value: text(options.value === undefined ? config[key] : options.value), placeholder: options.placeholder, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(event.target.value) };
    return <div className="space-y-2" key={key}><Label htmlFor={id}>{label}</Label>
      {options.multiline ? <Textarea {...props} rows={4} /> : <Input {...props} type={options.number ? 'number' : 'text'} min={options.min} max={options.max} />}
    </div>;
  };
  const select = (key: string, label: string, values: [string, string][], value?: string, change?: (value: string) => void) => {
    const current = value === undefined ? text(config[key]) : value;
    return <div className="space-y-2" key={key}><Label htmlFor={`${node.id}-${key}`}>{label}</Label>
      <select id={`${node.id}-${key}`} className="w-full h-10 rounded-md border border-input bg-background px-3 text-sm" value={current} onChange={(event) => (change || ((next: string) => update(key, next)))(event.target.value)}>
        <option value="">请选择</option>
        {current && !values.some(([item]) => item === current) && <option value={current}>{current}</option>}
        {values.map(([item, title]) => <option key={item} value={item}>{title}</option>)}
      </select>
    </div>;
  };
  const marketFields = <>
    {field('template_id', '应用模板 ID', { placeholder: '填写应用市场中的实际模板 ID' })}
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={config.install_from_cloud === true} onChange={(event) => update('install_from_cloud', event.target.checked)} />从云端应用市场安装</label>
  </>;
  const targetFields = <>
    {field('team_id', '团队 ID', { placeholder: '填写目标团队的真实 ID' })}
    {field('region_name', '集群名称', { placeholder: '填写目标集群名称' })}
  </>;
  const channel = text(config.channel);
  const providerKey = channel === 'feishu' ? 'lark' : channel;
  const provider = providerKey === 'lark' && !config.lark
    ? Object.fromEntries(['receive_id_type', 'receive_id', 'receive_ids', 'msg_type', 'content', 'uuid'].filter((key) => config[key] !== undefined).map((key) => [key, config[key]]))
    : record(config[providerKey]);
  const providerField = (key: string, label: string, options: { multiline?: boolean; number?: boolean; placeholder?: string } = {}) => field(`${providerKey}-${key}`, label, { ...options, value: provider[key] ?? '', onChange: (value) => update(providerKey, { ...provider, [key]: options.number ? (value === '' ? undefined : Number(value)) : value }) });

  return <div className="w-80 bg-card border-l border-border flex flex-col shrink-0">
    <div className="p-4 border-b border-border flex items-center justify-between"><h3 className="font-semibold text-sm">{taskNames[node.type] || node.type}</h3>
      <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="关闭任务配置" onClick={onClose}><X className="h-4 w-4" /></Button>
    </div>
    <div className="p-4 space-y-4 overflow-auto flex-1">
      {field('taskName', '任务名称', { value: node.name, onChange: (name) => onRename?.(node.id, name) })}
      <Separator />
      {node.type === 'deploy' && <>{targetFields}{marketFields}{field('app_name', '应用名称')}</>}
      {(node.type === 'canary' || node.type === 'canary-rollback') && <>
        {targetFields}
        {field('app_id', '原应用 ID', { number: true, min: 1 })}
        {node.type === 'canary' ? marketFields : field('template_id', '应用模板 ID')}
        {node.type === 'canary' && <>
          {select('taskType', '灰度任务类型', [['first', '首次灰度发布'], ['subsequent', '后续灰度调整']])}
          {field('market_name', '市场名称', { placeholder: '云端安装时填写实际市场名称' })}
          {field('domain_name', '灰度域名')}
          {field('gray_ratio', '灰度流量比例（%）', { number: true, min: 0, max: 100 })}
        </>}
      </>}
      {node.type === 'approval' && <>
        <p className="text-xs text-muted-foreground">审批由飞书处理，请填写已配置审批流程中的真实审批人 ID。</p>
        {field('approval_title', '审批标题')}
        {field('approval_description', '审批说明', { multiline: true })}
        {field('approvers', '审批人 ID', { value: stringList(config.approvers).join(','), placeholder: '多个 ID 用逗号分隔', onChange: (value) => update('approvers', value.split(',').map((item) => item.trim())) })}
        {field('timeout', '审批超时时间（秒）', { number: true, min: 1, placeholder: '默认 3600 秒' })}
      </>}
      {node.type === 'notification' && <>
        {select('channel', '通知渠道', [['lark', '飞书'], ...(channel === 'feishu' ? [['feishu', '飞书（兼容）'] as [string, string]] : [])])}
        {(providerKey === 'lark') && <>
          {select('receive_id_type', '接收人 ID 类型', [['open_id', 'Open ID'], ['user_id', '用户 ID'], ['union_id', 'Union ID'], ['email', '邮箱'], ['chat_id', '群 ID']], text(provider.receive_id_type), (value) => update('lark', { ...provider, receive_id_type: value }))}
          {providerField('receive_id', '接收人或群 ID')}
          {field('receive_ids', '多个接收人 ID', { value: stringList(provider.receive_ids).join(','), placeholder: '多个 ID 用逗号分隔', onChange: (value) => update('lark', { ...provider, receive_ids: value.split(',').map((item) => item.trim()) }) })}
          {select('msg_type', '消息类型', [['text', '文本'], ['interactive', '卡片']], text(provider.msg_type), (value) => update('lark', { ...provider, msg_type: value }))}
          {providerField('content', '通知内容', { multiline: true, placeholder: '填写飞书消息内容 JSON' })}
        </>}
        {channel && providerKey !== 'lark' && <p role="alert" className="text-sm text-destructive">当前通知渠道尚不支持发送，请改用飞书；原有参数会保留。</p>}
        {['dingtalk', 'wecom', 'slack'].includes(providerKey) && <>
          {providerField('webhook_url', 'Webhook 地址')}
          {providerKey === 'slack' ? providerField('text', '通知内容', { multiline: true }) : <>
            {select('msg_type', '消息类型', [['text', '文本'], ['markdown', 'Markdown']], text(provider.msg_type), (value) => update(providerKey, { ...provider, msg_type: value }))}
            {providerField('content', '通知内容', { multiline: true, placeholder: '填写渠道要求的消息内容' })}
          </>}
        </>}
      </>}
    </div>
  </div>;
}
