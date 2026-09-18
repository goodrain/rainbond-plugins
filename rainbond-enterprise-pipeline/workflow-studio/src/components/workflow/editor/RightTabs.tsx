import { cn } from '@/lib/utils';

interface Tab {
  id: string;
  label: string;
}

const tabs: Tab[] = [
  { id: 'variables', label: '变量' },
  { id: 'triggers', label: '触发器' },
  { id: 'notifications', label: '通知' },
  { id: 'advanced', label: '高级配置' },
];

interface RightTabsProps {
  activeTab: string | null;
  onTabClick: (tabId: string | null) => void;
}

export function RightTabs({ activeTab, onTabClick }: RightTabsProps) {
  return (
    <div className="w-9 bg-muted/30 border-l border-border flex flex-col items-center py-3 shrink-0">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          onClick={() => onTabClick(activeTab === tab.id ? null : tab.id)}
          className={cn(
            'w-7 py-2.5 text-[10px] text-center rounded hover:bg-muted transition-colors mb-1.5',
            activeTab === tab.id && 'bg-primary/10 text-primary font-medium'
          )}
          style={{ writingMode: 'vertical-rl' }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
