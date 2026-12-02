import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, MemoryRouter, Navigate, Routes, Route } from "react-router-dom";
import WorkflowList from "./pages/WorkflowList";
import WorkflowEditor from "./pages/WorkflowEditor";
import WorkflowMonitor from "./pages/WorkflowMonitor";
import WorkflowHistory from "./pages/WorkflowHistory";
import NotFound from "./pages/NotFound";
import { EmbeddedModeContext } from "./contexts/EmbeddedModeContext";

const queryClient = new QueryClient();

const App = ({ embedded = false }: { embedded?: boolean }) => {
  const Router = embedded ? MemoryRouter : BrowserRouter;
  return (
  <EmbeddedModeContext.Provider value={embedded}>
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <Router {...(embedded ? { initialEntries: ['/workflows'] } : {})}>
        <Routes>
          <Route path="/" element={<Navigate to="/workflows" replace />} />
          <Route path="/workflows" element={<WorkflowList />} />
          <Route path="/workflows/:id/edit" element={<WorkflowEditor />} />
          <Route path="/workflows/:id/monitor" element={<WorkflowMonitor />} />
          <Route path="/workflows/:id/history" element={<WorkflowHistory />} />
          {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Router>
    </TooltipProvider>
  </QueryClientProvider>
  </EmbeddedModeContext.Provider>
  );
};

export default App;
