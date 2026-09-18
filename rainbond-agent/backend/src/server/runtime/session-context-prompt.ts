import type { ChatMessage } from "../../llm/types.js";

function readContextString(
  sessionContext: Record<string, unknown>,
  ...keys: string[]
): string {
  for (const key of keys) {
    const value = sessionContext[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return "";
}

function buildWorkflowHints(input: {
  page: string;
  appId: string;
  componentId: string;
  componentSource: string;
  hasTeam: boolean;
  hasRegion: boolean;
}): string[] {
  const page = input.page.toLowerCase();
  const componentSource = input.componentSource.toLowerCase();

  if (page.includes("/version")) {
    return [
      "当前最可能相关的内嵌 Rainbond 流程：rainbond-app-version-assistant。",
      "当前页面位于版本中心，优先处理快照与运行态回滚，并优先考虑快照、回滚相关 MCP 工具。",
      "在这个页面语境下，优先按“快照、回滚”的版本中心语义回答问题。",
      "**当前 SaaS 部署模式下，发布应用模板到云市场 / 本地组件库（app share / publish）未对终端用户开放**：不要主动提议发布，也不要主动调用 rainbond_*_share_* / rainbond_get_app_publish_candidates 等发布相关工具。",
    ];
  }

  if (input.componentId) {
    const hints = [
      "当前最可能相关的内嵌 Rainbond 流程：rainbond-fullstack-troubleshooter、rainbond-delivery-verifier。",
      "当前上下文已经聚焦到组件级，优先围绕该组件做运行态诊断、交付确认或针对性配置检查。",
    ];

    if (componentSource === "route") {
      hints.push(
        "当前 component_id 来自 route 语境，可能不是可直接写入 MCP 的 service_id；在把它当成组件 service_id 前先验证。"
      );
    }

    return hints;
  }

  if (input.appId) {
    return [
      "当前最可能相关的内嵌 Rainbond 流程：rainbond-app-assistant、rainbond-fullstack-bootstrap、rainbond-delivery-verifier。",
      "当前上下文已经聚焦到应用级；如果用户谈部署/拉起，优先考虑 bootstrap；如果谈验收/访问地址，优先考虑 delivery verifier。",
    ];
  }

  if (input.hasTeam && input.hasRegion) {
    return [
      "当前最可能相关的内嵌 Rainbond 流程：rainbond-app-assistant。",
      "当前只有团队/集群范围，适合先查询应用列表、确定目标应用或进入模板安装 / 创建应用场景。",
    ];
  }

  return [
    "当前最可能相关的内嵌 Rainbond 流程：rainbond-app-assistant。",
    "当前范围仍偏宽，优先补足团队、集群、应用或组件上下文，再进入具体 Rainbond 流程。",
  ];
}

export function buildSessionContextPromptMessages(
  sessionContext?: Record<string, unknown>
): ChatMessage[] {
  if (!sessionContext || Object.keys(sessionContext).length === 0) {
    return [];
  }

  const enterpriseId = readContextString(
    sessionContext,
    "enterpriseId",
    "enterprise_id"
  );
  const teamName = readContextString(sessionContext, "teamName", "team_name");
  const regionName = readContextString(
    sessionContext,
    "regionName",
    "region_name"
  );
  const appId = readContextString(sessionContext, "appId", "app_id");
  const componentId = readContextString(
    sessionContext,
    "componentId",
    "component_id"
  );
  const componentSource = readContextString(
    sessionContext,
    "componentSource",
    "component_source"
  );
  const page = readContextString(sessionContext, "pathname", "page");

  const lines = [
    "## Current Session Context",
    enterpriseId ? `- enterprise_id: ${enterpriseId}` : "",
    teamName ? `- team_name: ${teamName}` : "",
    regionName ? `- region_name: ${regionName}` : "",
    appId ? `- app_id: ${appId}` : "",
    componentId ? `- component_id: ${componentId}` : "",
    componentSource ? `- component_source: ${componentSource}` : "",
    page ? `- page: ${page}` : "",
    "",
    ...buildWorkflowHints({
      page,
      appId,
      componentId,
      componentSource,
      hasTeam: !!teamName,
      hasRegion: !!regionName,
    }),
    "",
    "当 team_name、region_name、app_id、component_id 已经在当前上下文中存在时，优先直接使用这些上下文值。",
    "除非用户明确要求查看团队列表、切换团队或跨团队比较，否则不要为了确认当前团队再次调用 rainbond_query_teams。",
    "除非用户明确要求查看集群列表、切换集群或跨集群比较，否则不要为了确认当前集群再次调用 rainbond_query_regions。",
    "如果上下文已经能唯一定位当前团队、集群、应用或组件，就直接进入对应查询，不要重复向用户索要这些参数。",
    "",
    "**关于历史消息中的上下文值：** 如果对话历史里此前的 assistant 回复或 user 消息提及了与上面 ## Current Session Context 不同的 app_id / component_id / page / team_name / region_name，那些都是用户切换页面前的过期快照。当用户问及「当前 / 现在 / 这个页面」等表述时，**只能依据上面这一节的最新值回答，禁止从历史消息复用旧值**。",
  ].filter(Boolean);

  return [
    {
      role: "system",
      content: lines.join("\n"),
    },
  ];
}

/**
 * Compact "near-the-question" reminder injected immediately before the new
 * user message on continuation turns. Counters priorTurnMessages assistant
 * pollution: when several past turns were answered under an old context
 * snapshot (e.g. user lingered on /create/create-check then navigated to
 * /apps/187), the LLM tends to mimic the older assistant pattern. A second,
 * shorter context anchor right next to the new user message restores the
 * weight balance.
 *
 * Returns null when the session has no actionable context.
 */
export function buildSessionContextReminderMessage(
  sessionContext?: Record<string, unknown>,
  opts?: { activeSkillIds?: string[] }
): ChatMessage | null {
  const fields: string[] = [];

  if (sessionContext && Object.keys(sessionContext).length > 0) {
    const teamName = readContextString(sessionContext, "teamName", "team_name");
    const regionName = readContextString(
      sessionContext,
      "regionName",
      "region_name"
    );
    const appId = readContextString(sessionContext, "appId", "app_id");
    const componentId = readContextString(
      sessionContext,
      "componentId",
      "component_id"
    );
    const page = readContextString(sessionContext, "pathname", "page");

    if (page) fields.push(`page=${page}`);
    if (appId) fields.push(`app_id=${appId}`);
    if (componentId) fields.push(`component_id=${componentId}`);
    if (teamName) fields.push(`team=${teamName}`);
    if (regionName) fields.push(`region=${regionName}`);
  }

  const isFollowUpTurn = (opts?.activeSkillIds || []).length > 0;
  if (fields.length === 0 && !isFollowUpTurn) {
    return null;
  }

  const lines: string[] = [];
  if (fields.length > 0) {
    lines.push(
      `[Context anchor — refer to this for the user's next message] 当前焦点：${fields.join(
        ", "
      )}。如果对话历史里出现过其他 app/component/page 值，那是切换页面前的旧快照，本次回答必须以此处为准。`
    );
  }

  if (isFollowUpTurn) {
    lines.push(
      [
        "[Follow-up turn] 继续当前任务尚未完成的下一步，不要从头重复已经完成的诊断。",
        `本轮服务端实际激活的 Skill：${(opts?.activeSkillIds || []).join(
          ", "
        )}。只有本轮列表和系统提示词中的手册代表当前加载状态，历史 loaded_skill 回执不保证当前仍激活。`,
        "用户对上一轮问题的回答用于补齐任务信息，不自动意味着立即执行写操作。仍须完成当前阶段要求的参数规划、必要查询和审批；缺少会影响下一步的业务信息时可以询问，已知的需求和偏好不要重复问。",
        "只复用当前作用域内仍有效的事实。范围、权限、资源状态改变或证据不足时应重新查询；不要因历史里查过就假定它仍然有效。",
        "所需 Skill 未激活时先 select_skill；模块路径不确定时用 read_skill_module(skill_id=...) 查询索引，再按准确路径读取。",
        "必要的业务澄清与写操作审批不同。不要用审批代替监测偏好选择，也不要在已经获得授权后重复请求同一项授权。",
        "用户明确切换任务时按新任务处理，不把旧任务的参数、已完成步骤或授权自动套用到新任务。",
      ].join("\n")
    );
  }

  if (lines.length === 0) {
    return null;
  }

  return {
    role: "system",
    content: lines.join("\n\n"),
  };
}
