// When toolResultCache replays a previous tool result for an identical
// argument set, the LLM sees byte-for-byte the same content as last time
// and cannot tell that it was the same call. Real regression case
// (cs_1779149681822_3u, 2026-05-19): the model invoked
// rainbond_get_component_build_logs three times in a row with identical
// args and each time received the same truncated 20K payload, burning
// ~2.4 MB of context budget before giving up.
//
// Wrapping the cached content with an explicit "this was already cached"
// hint forces the model to either reuse the content from priorTurnMessages
// or refine arguments — which, for log-flavored tools, is exactly what the
// new tail/grep/offset/limit parameters are for.

const PER_TOOL_REFINE_HINT: Record<string, string> = {
  rainbond_get_component_build_logs:
    'add tail=N (e.g. tail=500) or grep="ERROR" / grep="BUILD FAILURE" to narrow the response',
  rainbond_get_component_logs:
    'add tail=N or grep="..." to narrow the response',
};

export interface CacheHitHintOptions {
  toolName: string;
  cachedAtMs: number;
  nowMs?: number;
}

export function appendCacheHitHint(
  cachedContent: string,
  options: CacheHitHintOptions
): string {
  const now = options.nowMs ?? Date.now();
  const ageSeconds = Math.max(0, Math.round((now - options.cachedAtMs) / 1000));
  const refineHint =
    PER_TOOL_REFINE_HINT[options.toolName] ??
    "change arguments to refetch different content";

  const note =
    `\n\n[cache hit: this exact ${options.toolName} call ran ${ageSeconds}s ago in the same run` +
    ` and returned the content above. Do not call it again with identical arguments —` +
    ` reuse this content directly, or ${refineHint}.]`;
  return cachedContent + note;
}
