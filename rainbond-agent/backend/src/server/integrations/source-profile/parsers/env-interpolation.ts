/**
 * compose `${VAR}` / `${VAR:-default}` / `${VAR-default}` 插值。
 *
 * 仅用于把 ports / volume 容器路径 / image 字符串里的占位符解析成字面值，
 * 喂给下游 Rainbond 编排。**env 原始值绝不写进 profile 输出**（§7 密钥红线）——
 * 这里算出来的值只在 parser 内部用于推断端口/路径，不会作为 envKeys/output 暴露。
 *
 * 解析失败（占位符无默认且变量未定义，或语法非法）一律返回 null，
 * 由调用方"宁缺勿错"地丢弃该条（§6.4 未知值纪律）。
 */

/**
 * 解析 .env / .env.example 文本为 key→value Map。
 * 只取 `KEY=VALUE` 形式，跳过注释和空行，剥离 export 前缀与包裹引号。
 */
export function parseEnvFile(content: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const stripped = line.startsWith("export ")
      ? line.slice("export ".length)
      : line;
    const eq = stripped.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const key = stripped.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }
    let value = stripped.slice(eq + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    out.set(key, value);
  }
  return out;
}

/** 解析单个占位符体（去掉 ${ } 后的内容），返回字面值或 null。 */
function resolvePlaceholder(
  body: string,
  vars: Map<string, string>
): string | null {
  // 形如 VAR、VAR:-default、VAR-default。default 自身可能含嵌套 ${...}，
  // 但嵌套已在调用前由内向外展开，这里 body 不再含 ${。
  const colonDash = body.indexOf(":-");
  if (colonDash !== -1) {
    const name = body.slice(0, colonDash);
    const def = body.slice(colonDash + 2);
    const v = vars.get(name);
    // :- 把空字符串视作未设置 → 用默认
    return v !== undefined && v !== "" ? v : def;
  }
  const dash = body.indexOf("-");
  if (dash !== -1) {
    const name = body.slice(0, dash);
    const def = body.slice(dash + 1);
    const v = vars.get(name);
    // - 仅在未设置时用默认；空字符串保留
    return v !== undefined ? v : def;
  }
  const v = vars.get(body);
  return v !== undefined ? v : null;
}

/**
 * 对一段字符串做插值。任一占位符无法解析则整体返回 null（宁缺勿错）。
 * 支持从内向外展开嵌套 `${A:-${B:-x}}`。
 */
export function interpolate(
  input: string,
  vars: Map<string, string>
): string | null {
  // 没有占位符直接返回
  if (!input.includes("${")) {
    return input;
  }

  let current = input;
  // 反复展开最内层（不含 ${ 的）占位符，直到没有 ${ 或卡住。
  // 上限避免病态输入死循环。
  for (let guard = 0; guard < 100; guard++) {
    const start = findInnermostPlaceholderStart(current);
    if (start === -1) {
      break;
    }
    const end = current.indexOf("}", start);
    if (end === -1) {
      return null; // 未闭合，语法非法
    }
    const body = current.slice(start + 2, end);
    const resolved = resolvePlaceholder(body, vars);
    if (resolved === null) {
      return null;
    }
    current = current.slice(0, start) + resolved + current.slice(end + 1);
  }
  // 仍残留 ${ 说明有解析不掉的部分
  return current.includes("${") ? null : current;
}

/** 找最内层 `${` 的起始下标：即其后到第一个 `}` 之间不再含 `${`。 */
function findInnermostPlaceholderStart(s: string): number {
  let last = -1;
  for (let i = 0; i + 1 < s.length; i++) {
    if (s[i] === "$" && s[i + 1] === "{") {
      last = i;
    }
  }
  return last;
}
