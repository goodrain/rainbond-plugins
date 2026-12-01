import { useContext, useState } from 'react';
import { AppHeader } from './AppHeader';
import { AppSidebar } from './AppSidebar';
import { EmbeddedModeContext } from '@/contexts/EmbeddedModeContext';

interface AppLayoutProps {
  children: React.ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const embedded = useContext(EmbeddedModeContext);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  if (embedded) {
    return <main className="h-screen min-h-0 overflow-auto bg-background">{children}</main>;
  }

  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader onMenuToggle={() => setSidebarCollapsed(!sidebarCollapsed)} />
      <div className="flex flex-1">
        <AppSidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} />
        <main className="flex-1 overflow-auto bg-background">
          {children}
        </main>
      </div>
    </div>
  );
}
