export const copilotRoutes = {
  createSession: "/api/v1/copilot/sessions",
  listSessions: "/api/v1/copilot/sessions",
  getSession(sessionId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}`;
  },
  deleteSession(sessionId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}`;
  },
  createMessageRun(sessionId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}/messages`;
  },
  getSessionMessages(sessionId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}/messages`;
  },
  cancelPendingApprovals(sessionId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}/cancel-pending`;
  },
  forceCancelRun(sessionId: string, runId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}/runs/${runId}/force-cancel`;
  },
  streamRunEvents(sessionId: string, runId: string): string {
    return `/api/v1/copilot/sessions/${sessionId}/runs/${runId}/events`;
  },
  decideApproval(approvalId: string): string {
    return `/api/v1/copilot/approvals/${approvalId}/decisions`;
  },
};
