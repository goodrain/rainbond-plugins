import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Settings,
  LayoutGrid,
  Monitor,
  Boxes,
  Users,
  Store,
  FileText,
  Calculator,
  Puzzle,
  Cog,
  Activity,
  Bell,
  GitBranch,
  ChevronLeft,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';

interface MenuItem {
  icon: React.ElementType;
  label: string;
  path: string;
  badge?: string;
}

interface MenuGroup {
  title: string;
  items: MenuItem[];
}

const menuGroups: MenuGroup[] = [
  {
    title: '',
    items: [
      { icon: Monitor, label: '平台总览', path: '/' },
    ],
  },
  {
    title: '资源管理',
    items: [
      { icon: Boxes, label: '集群管理', path: '/clusters' },
      { icon: LayoutGrid, label: '项目/团队', path: '/projects' },
      { icon: Users, label: '用户管理', path: '/users' },
      { icon: Store, label: '应用市场', path: '/marketplace' },
      { icon: FileText, label: '平台日志', path: '/logs' },
      { icon: Calculator, label: '计量计费', path: '/billing' },
    ],
  },
  {
    title: '平台设置',
    items: [
      { icon: Puzzle, label: '功能扩展', path: '/extensions' },
      { icon: Cog, label: '平台设置', path: '/settings' },
    ],
  },
  {
    title: '自动化',
    items: [
      { icon: GitBranch, label: '流水线', path: '/workflows', badge: 'New' },
    ],
  },
  {
    title: '可观测性',
    items: [
      { icon: Activity, label: '监控中心', path: '/monitoring' },
      { icon: Bell, label: '告警中心', path: '/alerts' },
    ],
  },
];

interface AppSidebarProps {
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
}

export function AppSidebar({ collapsed, onCollapse }: AppSidebarProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<'platform' | 'workspace'>('platform');

  const isActive = (path: string) => {
    if (path === '/') return location.pathname === '/';
    return location.pathname.startsWith(path);
  };

  return (
    <aside
      className={cn(
        'bg-sidebar border-r border-sidebar-border flex flex-col transition-all duration-300',
        collapsed ? 'w-16' : 'w-60'
      )}
    >
      {/* Tabs */}
      {!collapsed && (
        <div className="flex border-b border-sidebar-border">
          <button
            onClick={() => setActiveTab('platform')}
            className={cn(
              'flex-1 py-3 px-4 text-sm font-medium flex items-center justify-center gap-2 transition-colors',
              activeTab === 'platform'
                ? 'text-sidebar-primary border-b-2 border-sidebar-primary bg-sidebar-accent'
                : 'text-muted-foreground hover:bg-sidebar-accent/50'
            )}
          >
            <Settings className="h-4 w-4" />
            平台管理
          </button>
          <button
            onClick={() => setActiveTab('workspace')}
            className={cn(
              'flex-1 py-3 px-4 text-sm font-medium flex items-center justify-center gap-2 transition-colors',
              activeTab === 'workspace'
                ? 'text-sidebar-primary border-b-2 border-sidebar-primary bg-sidebar-accent'
                : 'text-muted-foreground hover:bg-sidebar-accent/50'
            )}
          >
            <LayoutGrid className="h-4 w-4" />
            工作空间
          </button>
        </div>
      )}

      {/* Menu */}
      <ScrollArea className="flex-1">
        <nav className="p-2">
          {menuGroups.map((group, groupIndex) => (
            <div key={groupIndex} className="mb-4">
              {group.title && !collapsed && (
                <div className="px-3 py-2 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  {group.title}
                </div>
              )}
              {group.items.map((item) => (
                <button
                  key={item.path}
                  onClick={() => navigate(item.path)}
                  className={cn(
                    'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors mb-0.5',
                    isActive(item.path)
                      ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                      : 'text-sidebar-foreground hover:bg-sidebar-accent/50'
                  )}
                  title={collapsed ? item.label : undefined}
                >
                  <item.icon className="h-5 w-5 flex-shrink-0" />
                  {!collapsed && (
                    <>
                      <span className="flex-1 text-left">{item.label}</span>
                      {item.badge && (
                        <span className="px-1.5 py-0.5 text-xs bg-primary text-primary-foreground rounded">
                          {item.badge}
                        </span>
                      )}
                    </>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>
      </ScrollArea>

      {/* Collapse button */}
      <div className="p-2 border-t border-sidebar-border">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onCollapse(!collapsed)}
          className="w-full justify-start text-muted-foreground"
        >
          <ChevronLeft className={cn('h-4 w-4 transition-transform', collapsed && 'rotate-180')} />
          {!collapsed && <span className="ml-2">收起菜单</span>}
        </Button>
      </div>
    </aside>
  );
}
