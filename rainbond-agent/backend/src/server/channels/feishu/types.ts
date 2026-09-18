export interface FeishuBindingCodeResponse {
  invitation_id?: string;
  code: string;
  expires_at: string;
  enterprise_id: string;
  region_name: string | null;
  user_id?: string;
  username?: string;
}

export interface FeishuBindingSummary {
  binding_id: string;
  user_id: string;
  username: string;
  open_id_masked: string;
  status: "active" | "disabled";
  bound_at: string;
  snapshot_expires_at: string;
}

export interface FeishuCurrentAccountSummary {
  user_id: string;
  username: string;
  role: "enterprise_admin";
  binding: FeishuBindingSummary | null;
}

export interface FeishuBindingOverview {
  current_account: FeishuCurrentAccountSummary;
  items: FeishuBindingSummary[];
}

export interface FeishuBindingStatus {
  enabled: boolean;
  configured: boolean;
  bound: boolean;
  notification_ready: boolean;
  notification_reason: string | null;
  handoff_ready: boolean;
  handoff_reason: string | null;
  connection?: {
    state: string;
    reconnect_attempts?: number;
    last_connect_time?: number;
    next_connect_time?: number;
  };
  binding?: FeishuBindingSummary;
}
