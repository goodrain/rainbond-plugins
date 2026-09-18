const NEXT_CHECK_AFTER_SECONDS = 90;

const POLLING_TOOL_TYPES: Record<string, string> = {
  rainbond_get_component_summary: "status",
  rainbond_get_component_detail: "status",
  rainbond_get_component_events: "events",
  rainbond_get_component_build_logs: "build_logs",
  rainbond_get_component_logs: "runtime_logs",
  rainbond_get_component_pods: "pods",
  rainbond_get_pod_detail: "pods",
};

const IN_FLIGHT_PHASES = new Set([
  "building",
  "waiting",
  "starting",
  "pending",
  "deploying",
  "upgrading",
  "checking",
  "undeploy",
  "not_start",
]);

const FAILURE_PHASES = new Set([
  "abnormal",
  "failed",
  "failure",
  "error",
  "crashloopbackoff",
  "imagepullbackoff",
  "errimagepull",
  "unschedulable",
]);

const SUCCESS_PHASES = new Set(["running", "closed", "success", "succeeded"]);

interface PollingTargetState {
  targetRefs: string[];
  serviceId?: string;
  eventId?: string;
  lastPhase: string;
  usedTypes: Set<string>;
}

export interface PollingGuardState {
  targets: Map<string, PollingTargetState>;
}

interface PollingToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

interface PollingObservationInput extends PollingToolCall {
  output: unknown;
}

export type PollingGuardDecision =
  | { defer: false }
  | {
      defer: true;
      output: Record<string, unknown>;
    };

export interface PollingObservationResult {
  inFlight: boolean;
  output: unknown;
}

export function createPollingGuardState(): PollingGuardState {
  return { targets: new Map() };
}

export function shouldDeferPollingToolCall(
  state: PollingGuardState,
  call: PollingToolCall
): PollingGuardDecision {
  const pollingType = POLLING_TOOL_TYPES[call.toolName];
  if (!pollingType) return { defer: false };

  const target = findExistingTarget(state, extractTargetRefs(call.input));
  if (!target || !target.usedTypes.has(pollingType)) {
    return { defer: false };
  }

  return {
    defer: true,
    output: buildDeferredOutput(call.toolName, pollingType, target),
  };
}

export function recordPollingObservation(
  state: PollingGuardState,
  observation: PollingObservationInput
): PollingObservationResult {
  const pollingType = POLLING_TOOL_TYPES[observation.toolName];
  if (!pollingType) {
    return { inFlight: false, output: observation.output };
  }

  const targetRefs = extractTargetRefs(observation.input);
  if (targetRefs.length === 0) {
    return { inFlight: false, output: observation.output };
  }

  const phase = detectPhase(observation.output);
  if (!phase) {
    return { inFlight: false, output: observation.output };
  }

  if (!IN_FLIGHT_PHASES.has(phase)) {
    clearTargets(state, targetRefs);
    return { inFlight: false, output: observation.output };
  }

  const target =
    findExistingTarget(state, targetRefs) ||
    ({
      targetRefs,
      serviceId: readString(observation.input.service_id),
      eventId: readString(observation.input.event_id),
      lastPhase: phase,
      usedTypes: new Set<string>(),
    } satisfies PollingTargetState);

  target.lastPhase = phase;
  target.serviceId = target.serviceId || readString(observation.input.service_id);
  target.eventId = target.eventId || readString(observation.input.event_id);
  target.usedTypes.add(pollingType);
  for (const ref of targetRefs) {
    state.targets.set(ref, target);
  }

  return {
    inFlight: true,
    output: attachPollingAdvice(observation.output, target),
  };
}

function buildDeferredOutput(
  requestedTool: string,
  pollingType: string,
  target: PollingTargetState
): Record<string, unknown> {
  return {
    polling_deferred: true,
    polling_type: pollingType,
    requested_tool: requestedTool,
    service_id: target.serviceId ?? null,
    event_id: target.eventId ?? null,
    last_phase: target.lastPhase,
    next_check_after_seconds: NEXT_CHECK_AFTER_SECONDS,
    message_to_user:
      "组件仍在构建或启动中；本轮已经检查过同类型状态，请稍后再继续查看。",
  };
}

function attachPollingAdvice(output: unknown, target: PollingTargetState): unknown {
  if (!output || typeof output !== "object" || Array.isArray(output)) {
    return output;
  }
  const record = output as Record<string, unknown>;
  const structuredContent =
    record.structuredContent && typeof record.structuredContent === "object"
      ? (record.structuredContent as Record<string, unknown>)
      : {};

  return {
    ...record,
    structuredContent: {
      ...structuredContent,
      polling_advice: {
        should_stop_polling: true,
        service_id: target.serviceId ?? null,
        event_id: target.eventId ?? null,
        last_phase: target.lastPhase,
        next_check_after_seconds: NEXT_CHECK_AFTER_SECONDS,
        message_to_user:
          "组件正在构建或启动中，当前没有新的终态结果；请直接回复用户当前仍在构建，稍后再继续检查。",
      },
    },
  };
}

function extractTargetRefs(input: Record<string, unknown>): string[] {
  const refs: string[] = [];
  const eventId = readString(input.event_id);
  const serviceId = readString(input.service_id);
  const podName = readString(input.pod_name);
  if (eventId) refs.push(`event:${eventId}`);
  if (serviceId) refs.push(`service:${serviceId}`);
  if (podName) refs.push(`pod:${podName}`);
  return refs;
}

function findExistingTarget(
  state: PollingGuardState,
  refs: string[]
): PollingTargetState | undefined {
  for (const ref of refs) {
    const target = state.targets.get(ref);
    if (target) return target;
  }
  return undefined;
}

function clearTargets(state: PollingGuardState, refs: string[]): void {
  const target = findExistingTarget(state, refs);
  const allRefs = target ? target.targetRefs : refs;
  for (const ref of allRefs) {
    state.targets.delete(ref);
  }
}

function detectPhase(output: unknown): string | null {
  const values = collectPrimitiveValues(output).map((value) => value.toLowerCase());

  if (values.some((value) => includesAny(value, FAILURE_PHASES))) return "failed";
  if (values.some((value) => /build\s+failed|deploy\s+failed|fatal:/.test(value))) {
    return "failed";
  }
  if (hasTruthyField(output, "pending")) return "building";

  const inFlight = values.find((value) => includesAny(value, IN_FLIGHT_PHASES));
  if (inFlight) {
    return [...IN_FLIGHT_PHASES].find((phase) => inFlight.includes(phase)) || "building";
  }

  if (values.some((value) => includesAny(value, SUCCESS_PHASES))) return "running";
  return null;
}

function includesAny(value: string, needles: Set<string>): boolean {
  for (const needle of needles) {
    if (value.includes(needle)) return true;
  }
  return false;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function collectPrimitiveValues(value: unknown, depth = 0): string[] {
  if (depth > 6 || value == null) return [];
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return [String(value)];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectPrimitiveValues(item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap((item) =>
      collectPrimitiveValues(item, depth + 1)
    );
  }
  return [];
}

function hasTruthyField(value: unknown, fieldName: string, depth = 0): boolean {
  if (depth > 6 || !value || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasTruthyField(item, fieldName, depth + 1));
  }
  const record = value as Record<string, unknown>;
  if (record[fieldName] === true) return true;
  return Object.values(record).some((item) =>
    hasTruthyField(item, fieldName, depth + 1)
  );
}
