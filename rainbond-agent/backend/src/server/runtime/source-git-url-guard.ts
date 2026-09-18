function readString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function preserveExplicitSourceGitUrl(
  toolName: string,
  args: Record<string, unknown>,
  userMessage: string
): Record<string, unknown> {
  const explicitProxyUrl = extractExplicitGitHubProxyUrl(userMessage);
  if (!explicitProxyUrl) {
    return args;
  }

  if (isTopLevelSourceGitUrlTool(toolName)) {
    return preserveTopLevelGitUrl(args, explicitProxyUrl);
  }

  if (toolName === "rainbond_build_component") {
    return preserveBuildInfoRepoUrl(args, explicitProxyUrl);
  }

  return args;
}

function preserveTopLevelGitUrl(
  args: Record<string, unknown>,
  explicitProxyUrl: string
): Record<string, unknown> {
  const currentGitUrl = readString(args.git_url);
  if (!shouldPreserveExplicitGitHubProxyUrl(currentGitUrl, explicitProxyUrl)) {
    return args;
  }
  return {
    ...args,
    git_url: explicitProxyUrl,
  };
}

function preserveBuildInfoRepoUrl(
  args: Record<string, unknown>,
  explicitProxyUrl: string
): Record<string, unknown> {
  const buildInfo = asRecord(args.build_info) || {};
  const currentRepoUrl = readString(buildInfo.repo_url);
  if (!shouldPreserveExplicitGitHubProxyUrl(currentRepoUrl, explicitProxyUrl)) {
    return args;
  }
  return {
    ...args,
    build_info: {
      ...buildInfo,
      repo_url: explicitProxyUrl,
    },
  };
}

function isTopLevelSourceGitUrlTool(toolName: string): boolean {
  return (
    toolName === "rainbond_create_component_from_source" ||
    toolName === "rainbond_update_component_build_source"
  );
}

function shouldPreserveExplicitGitHubProxyUrl(
  currentUrl: string,
  explicitProxyUrl: string
): boolean {
  if (currentUrl === explicitProxyUrl) {
    return false;
  }
  return (
    !currentUrl ||
    isMalformedGitHubUrl(currentUrl) ||
    referencesSameGitHubRepository(currentUrl, explicitProxyUrl)
  );
}

function extractExplicitGitHubProxyUrl(message: string): string {
  const match = (message || "").match(
    /https:\/\/(?:ghfast\.top|gh\.rainbond\.cc)\/https:\/\/github\.com\/[^\s"'`<>\]\[()（）,，。；;]+/i
  );
  return match ? match[0] : "";
}

function isMalformedGitHubUrl(value: string): boolean {
  return (
    /^https?\/\/{0,2}github\.com\//i.test(value) ||
    /^https?\/{3,}github\.com\//i.test(value) ||
    /^https?:?\/{0,2}github\.com\//i.test(value)
  );
}

function referencesSameGitHubRepository(
  candidateUrl: string,
  explicitProxyUrl: string
): boolean {
  const candidateRepo = extractGitHubRepoPath(candidateUrl);
  const explicitRepo = extractGitHubRepoPath(explicitProxyUrl);
  return !!candidateRepo && !!explicitRepo && candidateRepo === explicitRepo;
}

function extractGitHubRepoPath(value: string): string {
  const match = (value || "").match(
    /github\.com\/([^/\s"'`<>\]\[()（）,，。；;]+)\/([^/\s"'`<>\]\[()（）,，。；;?]+)(?:\.git)?/i
  );
  if (!match) {
    return "";
  }
  const owner = match[1].toLowerCase();
  const repo = match[2].replace(/\.git$/i, "").toLowerCase();
  return `${owner}/${repo}`;
}
