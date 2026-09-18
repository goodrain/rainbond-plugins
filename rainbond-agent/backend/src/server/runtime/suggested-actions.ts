export interface SuggestedActionOption {
  actionId: string;
  optionKey: string;
  label: string;
  description: string;
  recommended?: boolean;
  source: "llm_fallback" | "llm_structured";
}

export interface SuggestedActionPayload {
  summary: string;
  mainContent: string;
  actions: SuggestedActionOption[];
}

const STRUCTURED_SUGGESTED_ACTIONS_BLOCK_RE =
  /<RB_SUGGESTED_ACTIONS>\s*([\s\S]*?)\s*<\/RB_SUGGESTED_ACTIONS>/i;

const OPTION_HEADING_RE =
  /^(?:\d+[\.\)、]\s*)?(?:[-*]\s*)?(?:\*\*)?\s*方案\s*([A-Za-z0-9一二三四五六七八九十]+)\s*[:：.\-、]?\s*(.*?)(?:\*\*)?$/;
const ALT_OPTION_HEADING_RE =
  /^(?:\d+[\.\)、]\s*)?(?:[-*]\s*)?(?:\*\*)?\s*(?:选项|option)\s*([A-Za-z0-9一二三四五六七八九十]+)\s*[:：.\-、]?\s*(.*?)(?:\*\*)?$/i;
const SUGGESTION_SECTION_RE = /^(后续建议|推荐方案|建议方案|下一步建议)\s*[:：]?$/;
const SUGGESTION_TRAILING_STOP_RE =
  /^(?:(?:请问)?你倾向(?:于)?哪个方案|如果选(?:择)?方案|如果你选|请选择方案|告诉我你倾向|基于本次查询结果|已完成 .* 查询|基于当前查询结果|当前建议优先走|structured output|troubleshootresult:|problem judgment|actions taken|verification result|follow-up advice|```|--\s*$)/i;
const INLINE_STOP_MARKERS = [
  /(请问)?你倾向(?:于)?哪个方案/i,
  /你倾向哪个方案/i,
  /如果选方案/i,
  /如果选择方案/i,
  /如果你选/i,
  /请选择方案/i,
  /告诉我你倾向/i,
  /需要我帮你执行/i,
  /基于本次查询结果/i,
  /已完成 .* 查询/i,
  /基于当前查询结果/i,
  /当前建议优先走/i,
  /structured output/i,
  /troubleshootresult:/i,
  /problem judgment/i,
  /actions taken/i,
  /verification result/i,
  /follow-up advice/i,
  /```/i,
  /\s--\s/,
];

function stripInlineMarkdown(input: string): string {
  return String(input || "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`(.*?)`/g, "$1")
    .trim();
}

function splitAtInlineStopMarker(line: string): {
  before: string;
  stopped: boolean;
} {
  let stopIndex = -1;

  INLINE_STOP_MARKERS.forEach((pattern) => {
    const matchedIndex = line.search(pattern);
    if (matchedIndex === -1) {
      return;
    }
    if (stopIndex === -1 || matchedIndex < stopIndex) {
      stopIndex = matchedIndex;
    }
  });

  if (stopIndex === -1) {
    return {
      before: line.trim(),
      stopped: false,
    };
  }

  return {
    before: line.slice(0, stopIndex).trim(),
    stopped: true,
  };
}

function buildStructuredActionId(optionKey: string, index: number): string {
  const token = String(optionKey || index + 1)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "_");
  return `structured:${token || index + 1}`;
}

function normalizeStructuredAction(
  rawAction: unknown,
  index: number
): SuggestedActionOption | null {
  if (!rawAction || typeof rawAction !== "object") {
    return null;
  }

  const action = rawAction as Record<string, unknown>;
  const optionKeyRaw = action.optionKey ?? action.option_key ?? String(index + 1);
  const labelRaw = action.label;
  const descriptionRaw = action.description;
  const actionIdRaw = action.actionId ?? action.action_id;

  const optionKey = String(optionKeyRaw || index + 1).trim();
  const label = typeof labelRaw === "string" && labelRaw.trim()
    ? labelRaw.trim()
    : `方案${optionKey || index + 1}`;
  const description =
    typeof descriptionRaw === "string" ? descriptionRaw.trim() : "";

  if (!description) {
    return null;
  }

  return {
    actionId:
      typeof actionIdRaw === "string" && actionIdRaw.trim()
        ? actionIdRaw.trim()
        : buildStructuredActionId(optionKey, index),
    optionKey: optionKey || String(index + 1),
    label,
    description,
    recommended: action.recommended === true,
    source: "llm_structured",
  };
}

function extractStructuredSuggestedActionsFromBlock(
  content: string
): SuggestedActionPayload | null {
  const matched = String(content || "").match(STRUCTURED_SUGGESTED_ACTIONS_BLOCK_RE);
  if (!matched || !matched[1]) {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(matched[1]);
  } catch {
    return null;
  }

  const actionsRaw = Array.isArray(parsed.actions) ? parsed.actions : [];
  const actions = actionsRaw
    .map((item, index) => normalizeStructuredAction(item, index))
    .filter((item): item is SuggestedActionOption => !!item);

  if (actions.length === 0) {
    return null;
  }

  const visibleContent = String(content || "")
    .replace(STRUCTURED_SUGGESTED_ACTIONS_BLOCK_RE, "")
    .trim();
  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim()
      : "后续建议";

  return {
    summary,
    mainContent: visibleContent,
    actions,
  };
}

export function extractSuggestedActionsFromText(
  content: string
): SuggestedActionPayload | null {
  if (!content || typeof content !== "string") {
    return null;
  }

  const structuredPayload = extractStructuredSuggestedActionsFromBlock(content);
  if (structuredPayload) {
    return structuredPayload;
  }

  const lines = content.split("\n");
  type ParsedSuggestedAction = Omit<SuggestedActionOption, "actionId" | "source"> & {
    descriptionLines: string[];
  };
  const actions: ParsedSuggestedAction[] = [];
  let current:
    | ParsedSuggestedAction
    | null = null;
  let firstOptionLineIndex = -1;
  let stopSuggestionParsing = false;

  lines.forEach((rawLine, lineIndex) => {
    if (stopSuggestionParsing) {
      return;
    }

    const line = stripInlineMarkdown(rawLine);
    if (!line) {
      return;
    }

    const headingMatch = line.match(OPTION_HEADING_RE) || line.match(ALT_OPTION_HEADING_RE);
    if (headingMatch) {
      if (firstOptionLineIndex === -1) {
        firstOptionLineIndex = lineIndex;
      }
      if (current) {
        actions.push(current);
      }
      const labelSplit = splitAtInlineStopMarker(
        headingMatch[2] ? headingMatch[2].trim() : ""
      );
      current = {
        optionKey: headingMatch[1],
        label: labelSplit.before || `方案${headingMatch[1]}`,
        description: "",
        descriptionLines: [],
      };
      if (labelSplit.stopped) {
        stopSuggestionParsing = true;
      }
      return;
    }

    if (!current) {
      return;
    }

    if (SUGGESTION_TRAILING_STOP_RE.test(line)) {
      stopSuggestionParsing = true;
      return;
    }

    const normalizedLine = line.replace(/^[-*]\s*/, "").trim();
    const splitLine = splitAtInlineStopMarker(normalizedLine);
    if (splitLine.before) {
      current.descriptionLines.push(splitLine.before);
    }
    if (splitLine.stopped) {
      stopSuggestionParsing = true;
    }
  });

  if (current) {
    actions.push(current);
  }

  if (actions.length === 0) {
    return null;
  }

  const recommendedMatch = stripInlineMarkdown(content).match(
    /(?:建议|推荐)(?:优先)?(?:走|选|采用)?方案\s*([A-Za-z0-9一二三四五六七八九十]+)/i
  );
  const recommendedKey = recommendedMatch?.[1]?.trim().toUpperCase() || "";
  let suggestionSectionIndex = firstOptionLineIndex;

  if (firstOptionLineIndex > 0) {
    for (let index = firstOptionLineIndex - 1; index >= 0; index -= 1) {
      const candidate = stripInlineMarkdown(lines[index]);
      if (!candidate) {
        continue;
      }
      if (SUGGESTION_SECTION_RE.test(candidate)) {
        suggestionSectionIndex = index;
        break;
      }
      if (candidate.length > 0) {
        break;
      }
    }
  }

  const mainContent = lines
    .slice(0, Math.max(0, suggestionSectionIndex))
    .join("\n")
    .trim();
  const suggestionSummaryLine =
    suggestionSectionIndex > -1
      ? stripInlineMarkdown(lines[suggestionSectionIndex] || "")
      : "";

  return {
    summary:
      suggestionSummaryLine && SUGGESTION_SECTION_RE.test(suggestionSummaryLine)
        ? suggestionSummaryLine
        : "后续建议",
    mainContent,
    actions: actions.map((item) => ({
      actionId: `fallback:${item.optionKey.trim().toUpperCase()}`,
      optionKey: item.optionKey,
      label: item.label,
      description: item.descriptionLines.join(" "),
      recommended:
        !!recommendedKey &&
        item.optionKey.trim().toUpperCase() === recommendedKey,
      source: "llm_fallback",
    })),
  };
}
