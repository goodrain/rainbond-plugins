// Truncate tool-call result payloads before they are appended to the LLM
// message history. The trace event still carries the full output to the
// frontend; only the LLM-facing copy is shrunk so multi-turn context stays
// affordable and prefix caching keeps working.

const DEFAULT_TOOL_MESSAGE_BUDGET = 6_000;
const HEAD_RATIO = 0.7;
const MIN_TAIL_CHARS = 400;

// Per-tool overrides. Log-flavored tools need (a) bigger budgets because
// the user-visible information (real error line) is in the body, not in a
// short summary header, and (b) tail-biased truncation because build /
// runtime errors usually surface near the END of the log stream, not the
// beginning.
const PER_TOOL_BUDGETS: Record<string, number> = {
  rainbond_get_component_build_logs: 20_000,
  rainbond_get_component_logs: 20_000,
  rainbond_get_component_events: 12_000,
  rainbond_get_pod_detail: 12_000,
  // Skill modules must arrive whole: a silently truncated rules module is
  // worse than an unread one (the LLM executes with missing rules while
  // believing it read them). Largest current module is ~18.5k chars
  // (bootstrap modules/30-creation-rules.md); keep headroom above that.
  read_skill_module: 30_000,
};

const PER_TOOL_HEAD_RATIO: Record<string, number> = {
  // Build / runtime logs: error context appears at the tail. Keep more of
  // the tail so the actual stack trace / error message survives.
  rainbond_get_component_build_logs: 0.3,
  rainbond_get_component_logs: 0.3,
};

// Per-tool truncation hint. The generic "narrower arguments to refetch" hint
// is misleading when the tool actually has dedicated filtering parameters
// (tail / grep / offset / limit on build_logs). Direct the LLM at the
// concrete parameter names instead.
const PER_TOOL_TRUNCATION_HINT: Record<string, string> = {
  rainbond_get_component_build_logs:
    'Call rainbond_get_component_build_logs again with tail=N (e.g. tail=500) to fetch only the last N log entries, or grep="ERROR" / grep="BUILD FAILURE" / grep="Caused by" to filter for the actual failure line. offset+limit also supported for paging.',
  rainbond_get_component_logs:
    'Call rainbond_get_component_logs again with tail=N to fetch only the last N entries, or grep="..." to filter — full logs are usually too large for context.',
};

export interface TruncateToolMessageOptions {
  budget?: number;
  toolName?: string;
}

export function truncateToolMessageContent(
  content: string,
  options: TruncateToolMessageOptions = {}
): string {
  const perToolBudget = options.toolName
    ? PER_TOOL_BUDGETS[options.toolName]
    : undefined;
  const budget = options.budget ?? perToolBudget ?? DEFAULT_TOOL_MESSAGE_BUDGET;
  if (!content || content.length <= budget) {
    return content;
  }

  // First try items-aware truncation: many Rainbond tool results are JSON
  // payloads with an `items` array (build logs, runtime logs, events, pods).
  // Slicing characters of such payloads breaks JSON and routinely cuts log
  // entries in half. Slicing whole items keeps the result parseable and
  // preserves the tail (where errors usually are).
  const itemsAware = tryTruncateByItems(content, budget, options.toolName);
  if (itemsAware !== null) {
    return itemsAware;
  }

  // Fallback: character-level truncation preserving head + tail.
  const perToolHeadRatio = options.toolName
    ? PER_TOOL_HEAD_RATIO[options.toolName]
    : undefined;
  const headRatio = perToolHeadRatio ?? HEAD_RATIO;
  const headBudget = Math.max(
    Math.floor(budget * headRatio),
    budget - MIN_TAIL_CHARS
  );
  const tailBudget = Math.max(budget - headBudget, MIN_TAIL_CHARS);
  const head = content.slice(0, headBudget);
  const tail = content.slice(-tailBudget);
  const droppedChars = content.length - head.length - tail.length;
  const toolHint = buildToolHint(options.toolName);

  return [
    head,
    `\n... [truncated ${droppedChars} chars from the middle to fit context budget;` +
      ` original length ${content.length} chars.${toolHint}]\n`,
    tail,
  ].join("");
}

function buildToolHint(toolName: string | undefined): string {
  if (toolName) {
    const specific = PER_TOOL_TRUNCATION_HINT[toolName];
    if (specific) {
      return " " + specific;
    }
    return ` Call ${toolName} again with narrower arguments to refetch.`;
  }
  return " Call the same tool again with narrower arguments to refetch.";
}

interface ItemsContainer {
  items: unknown[];
  setItems: (next: unknown[], meta: ItemsTruncationMeta) => void;
}

interface ItemsTruncationMeta {
  droppedItemsCount: number;
  totalUnfiltered: number;
  hint: string;
}

function tryTruncateByItems(
  content: string,
  budget: number,
  toolName: string | undefined
): string | null {
  // Cheap early-out: payload must at least look like a JSON object containing
  // an "items" array. Saves the cost of JSON.parse for log-flavored payloads
  // that come back as plain text.
  if (!content.startsWith("{") || !content.includes('"items"')) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }

  const container = findItemsContainer(parsed);
  if (!container || container.items.length === 0) {
    return null;
  }

  const original = container.items;
  const hint =
    (toolName && PER_TOOL_TRUNCATION_HINT[toolName]) ||
    `Call ${toolName ?? "the same tool"} again with narrower arguments to refetch.`;

  // Binary-search the largest tail slice that still fits the budget once
  // serialized. Tail-bias because build/runtime errors live at the end.
  let lo = 0;
  let hi = original.length;
  let bestCount = 0;
  let bestSerialized: string | null = null;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (mid === 0) {
      lo = mid + 1;
      continue;
    }
    const candidate = original.slice(-mid);
    container.setItems(candidate, {
      droppedItemsCount: original.length - candidate.length,
      totalUnfiltered: original.length,
      hint,
    });
    const serialized = JSON.stringify(parsed);
    if (serialized.length <= budget) {
      bestCount = mid;
      bestSerialized = serialized;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (bestSerialized && bestCount > 0) {
    return bestSerialized;
  }

  // Even keeping a single item overflows the budget — fall back to char
  // truncation so the caller still gets _something_ within budget.
  return null;
}

function findItemsContainer(node: unknown): ItemsContainer | null {
  if (!isPlainObject(node)) {
    return null;
  }
  const direct = pickItems(node);
  if (direct) return direct;

  // Many Rainbond MCP responses wrap the real payload under
  // `structuredContent`. Check that one extra level explicitly rather than
  // recursing arbitrarily — keeps behaviour predictable.
  const nested = (node as Record<string, unknown>).structuredContent;
  if (isPlainObject(nested)) {
    return pickItems(nested as Record<string, unknown>);
  }
  return null;
}

function pickItems(obj: Record<string, unknown>): ItemsContainer | null {
  const items = obj.items;
  if (!Array.isArray(items)) return null;
  return {
    items,
    setItems(next, meta) {
      obj.items = next;
      obj._truncated = true;
      obj._dropped_items_count = meta.droppedItemsCount;
      obj._total_unfiltered = meta.totalUnfiltered;
      obj._truncation_hint = meta.hint;
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
