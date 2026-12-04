import { useContext, useEffect, useRef, useState } from 'react';
import { AppHeader } from './AppHeader';
import { AppSidebar } from './AppSidebar';
import { EmbeddedModeContext } from '@/contexts/EmbeddedModeContext';

interface AppLayoutProps {
  children: React.ReactNode;
  workspace?: boolean;
}

export function AppLayout({ children, workspace = false }: AppLayoutProps) {
  const embedded = useContext(EmbeddedModeContext);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!embedded || !content.current || !window.frameElement) return;
    const frame = window.frameElement as HTMLIFrameElement;
    const host = frame.ownerDocument.defaultView;
    const resize = () => {
      // Lists follow their content; editors use the space below the host title.
      let bottomInset = 0;
      for (let parent = frame.parentElement; parent && parent !== frame.ownerDocument.body; parent = parent.parentElement) {
        const style = host?.getComputedStyle(parent);
        if (style) bottomInset += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.marginBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0);
      }
      const height = workspace
        ? Math.max(480, (host?.innerHeight || 800) - frame.getBoundingClientRect().top - Math.max(24, bottomInset))
        : Math.max(280, content.current?.scrollHeight || 0);
      frame.style.height = `${Math.ceil(height)}px`;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(content.current);
    host?.addEventListener('resize', resize);
    resize();
    return () => { observer.disconnect(); host?.removeEventListener('resize', resize); };
  }, [embedded, workspace]);

  if (embedded) {
    return <main ref={content} className={`pipeline-app ${workspace ? 'pipeline-workspace' : 'pipeline-page'}`}>{children}</main>;
  }

  return (
    <div className="min-h-screen flex flex-col">
      <AppHeader onMenuToggle={() => setSidebarCollapsed(!sidebarCollapsed)} />
      <div className="flex flex-1 min-w-0">
        <AppSidebar collapsed={sidebarCollapsed} onCollapse={setSidebarCollapsed} />
        <main className={`pipeline-app flex-1 min-w-0 ${workspace ? 'pipeline-workspace' : 'pipeline-page'}`}>
          {children}
        </main>
      </div>
    </div>
  );
}
