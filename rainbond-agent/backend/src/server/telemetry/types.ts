export type TelemetryEventKind =
  | "platform.heartbeat"
  | "agent.session.created"
  | "agent.run.created"
  | "agent.run.completed"
  | "agent.question.created"
  | "agent.answer.created"
  | "agent.skill.called"
  | "agent.mcp.called"
  | "agent.mcp.failed";

export interface TelemetryEvent {
  event_id: string;
  event_kind: TelemetryEventKind;
  occurred_at: string;
  tenant_id_hash?: string;
  user_id_hash?: string;
  session_id?: string;
  run_id?: string;
  name?: string;
  status?: "success" | "error" | "pending" | "started";
  duration_ms?: number;
  error_code?: string;
  error_message?: string;
  context?: Record<string, unknown>;
  payload?: Record<string, unknown>;
}

export interface PlatformHeartbeat {
  platform_id: string;
  install_id?: string;
  edition?: string;
  version?: string;
  metrics?: {
    region_count?: number;
    team_count?: number;
    app_count?: number;
    user_count?: number;
  };
  metadata?: Record<string, unknown>;
}

export interface TelemetryClient {
  enqueue(event: Omit<TelemetryEvent, "event_id" | "occurred_at"> & Partial<Pick<TelemetryEvent, "event_id" | "occurred_at">>): Promise<void>;
  flush(): Promise<void>;
  heartbeat(payload?: Partial<PlatformHeartbeat>): Promise<void>;
  close(): Promise<void>;
}
