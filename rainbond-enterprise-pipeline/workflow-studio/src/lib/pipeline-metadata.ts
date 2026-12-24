import { consoleRequest, getPluginRuntime, pluginLookupRequest } from './plugin-request';

export interface MetadataOptions { signal?: AbortSignal }
export interface LoadTemplatesOptions extends MetadataOptions {
  teamName?: string;
  onProgress?: (templates: TemplateOption[]) => void;
  cacheCloud?: boolean;
}
export interface RegionOption { id: string; name: string; regionName: string }
export interface TeamOption { id: string; name: string; teamName: string; regions: RegionOption[] }
export interface TemplateOption {
  id: string;
  key: string;
  name: string;
  defaultAppName: string;
  installFromCloud: boolean;
  marketName?: string;
  versions: string[];
}
export interface ApplicationOption { id: string; name: string; teamId: string; regionName: string }
export interface DomainOption { id: string; name: string }
export interface ApproverOption { id: string; name: string; departmentName?: string }

export class PartialTemplateCatalogError extends Error {
  readonly availableTemplates: TemplateOption[];
  constructor(availableTemplates: TemplateOption[], failedSources: string[]) {
    super(`应用模板目录未能完整加载：${failedSources.join('；')}。${availableTemplates.length ? '已读取成功的模板仍可选择。' : '请检查应用市场配置后重试。'}`);
    this.name = 'PartialTemplateCatalogError';
    this.availableTemplates = availableTemplates;
  }
}

type Row = Record<string, unknown>;
const pageSize = 100;
const maxPages = 100;
const row = (value: unknown, label: string): Row => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}格式无效`);
  return value as Row;
};
const rows = (value: unknown, label: string): Row[] => {
  if (!Array.isArray(value)) throw new Error(`${label}格式无效`);
  return value.map(item => row(item, label));
};
const string = (value: unknown): string => typeof value === 'string' ? value : '';
function identifier(value: unknown): string {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : string(value);
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw new Error('平台记录标识无效');
  return text;
}
function context() {
  const runtime = getPluginRuntime();
  if (!runtime.enterpriseId || !runtime.regionName) throw new Error('未获取到当前企业和集群，请从平台打开流水线');
  return { enterpriseId: identifier(runtime.enterpriseId), regionName: identifier(runtime.regionName) };
}
function endpoint(path: string, query: Record<string, string | number> = {}) {
  const params = new URLSearchParams();
  Object.entries(query).forEach(([key, value]) => params.set(key, String(value)));
  const encoded = params.toString();
  return encoded ? `${path}?${encoded}` : path;
}

async function readPages(path: string, query: Record<string, string | number>, options: MetadataOptions, nested = false): Promise<Row[]> {
  const result: Row[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const response = await consoleRequest(endpoint(path, { ...query, page, page_size: pageSize }), options);
    const data = row(response.data, '平台响应');
    const bean = data.bean == null ? {} : row(data.bean, '平台分页');
    const items = rows(nested ? bean.list : data.list, '平台列表');
    const total = nested ? bean.total_count : data.total ?? bean.total;
    if (total != null && (!Number.isSafeInteger(total) || Number(total) < 0)) throw new Error('平台分页数量无效');
    result.push(...items);
    if (total == null || result.length >= Number(total)) return result;
    if (!items.length) throw new Error('平台分页记录不完整，请重新加载');
  }
  throw new Error('平台分页数量过多，请缩小查询范围');
}

/** The enterprise teams DTO exposes tenant_id, not its database AutoField ID. */
export async function loadTeams(options: MetadataOptions = {}): Promise<TeamOption[]> {
  const current = context();
  const data = await readPages(`/console/enterprise/${current.enterpriseId}/teams`, {}, options, true);
  return data.map(team => {
    const regions = team.region_list == null ? (string(team.region) ? [{ region_name: team.region }] : []) : rows(team.region_list, '团队集群');
    return {
      id: identifier(team.tenant_id ?? team.team_id),
      name: string(team.team_alias) || string(team.tenant_alias) || string(team.team_name) || string(team.tenant_name),
      teamName: identifier(team.team_name ?? team.tenant_name),
      regions: regions.map(region => ({ id: identifier(region.region_name), regionName: identifier(region.region_name), name: string(region.region_alias) || string(region.region_alisa) || string(region.region_name) })),
    };
  }).filter(team => team.regions.some(region => region.regionName === current.regionName));
}

function architectureValues(value: unknown): string[] {
  if (typeof value === 'string') return value.split(/[,&]/).map(item => item.trim()).filter(Boolean);
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value;
  return [];
}

interface TemplateVersion { version: string; arch: string[]; complete: unknown; enabled: unknown; updated: string }
interface TemplateModel { id: string; name: string; versions: TemplateVersion[] }
function templateVersion(version: Row): TemplateVersion {
  return {
    version: string(version.version) || string(version.app_version), arch: architectureValues(version.arch),
    complete: version.is_complete, enabled: version.enable, updated: string(version.update_time),
  };
}
function templateModel(template: Row): TemplateModel {
  return {
    id: identifier(template.app_id ?? template.app_key ?? template.appKeyID), name: string(template.app_name) || string(template.name),
    versions: rows(template.versions_info ?? template.versions ?? [], '模板版本').map(templateVersion),
  };
}
function compatible(version: TemplateVersion, architectures: string[]) {
  return Boolean(version.version && version.arch.length && version.arch.every(arch => architectures.includes(arch)) &&
    version.complete !== false && version.enabled !== false);
}
function templateOption(template: TemplateModel, version: string, marketName?: string): TemplateOption {
  const { id, name } = template;
  if (!name) throw new Error('应用模板缺少名称');
  return {
    id, key: marketName ? `cloud:${marketName}:${id}` : `local:${id}`,
    name, defaultAppName: name, installFromCloud: Boolean(marketName),
    ...(marketName ? { marketName } : {}), versions: [version],
  };
}

// SmartDeployTemplateView selects local versions by -update_time, even when
// the catalog displays release/semantic versions first. Never substitute an
// older compatible release for the version that execution will really install.
function localDefault(versions: TemplateVersion[], architectures: string[]): string | null {
  if (!versions.length) return null;
  const dated = versions.map(version => ({ version, time: /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(version.updated)
    ? Date.parse(version.updated.replace(' ', 'T').replace(/(T\d\d:\d\d:\d\d(?:\.\d+)?)$/, '$1Z')) : NaN }));
  if (dated.some(item => !Number.isFinite(item.time))) return null;
  const latest = Math.max(...dated.map(item => item.time));
  const candidates = dated.filter(item => item.time === latest).map(item => item.version);
  if (new Set(candidates.map(item => item.version)).size !== 1 ||
    candidates.some(item => item.complete !== true || !compatible(item, architectures))) return null;
  return candidates[0].version;
}

async function eachBounded<T>(items: T[], action: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(5, items.length) }, async () => {
    while (next < items.length) await action(items[next++]);
  }));
}

interface CloudCatalogResult {
  templates: TemplateOption[];
  failures: string[];
}

const CLOUD_CACHE_TTL_MS = 60_000;
const cloudTemplateCache = new Map<string, { templates: TemplateOption[]; expiresAt: number }>();
const cloudTemplateInFlight = new Map<string, Promise<CloudCatalogResult>>();

export function clearTemplateCatalogCache() {
  cloudTemplateCache.clear();
  cloudTemplateInFlight.clear();
}

function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || ((error instanceof Error || error instanceof DOMException) && error.name === 'AbortError');
}

function abortError(signal?: AbortSignal): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function dedupeTemplates(items: TemplateOption[]): TemplateOption[] {
  return [...new Map(items.map(item => [item.key, item])).values()];
}

async function readCloudTemplates(
  enterpriseId: string,
  architectures: string[],
  requestOptions: MetadataOptions,
  onMarketProgress?: (templates: TemplateOption[]) => void,
): Promise<CloudCatalogResult> {
  const templates: TemplateOption[] = [];
  const failures: string[] = [];
  const sourceFailure = (label: string, error: unknown) => {
    if (isAbortFailure(error, requestOptions.signal)) throw error;
    failures.push(`${label}：${error instanceof Error ? error.message : '读取失败'}`);
  };
  let markets: Row[] = [];
  try {
    const marketsResponse = await consoleRequest(`/console/enterprise/${enterpriseId}/cloud/markets?extend=true`, requestOptions);
    // Market rows may include credentials in older Console DTOs. Only the name
    // is consumed here; raw rows are never cached or passed to a UI component.
    markets = rows(row(marketsResponse.data, '应用市场响应').list, '应用市场');
  } catch (error) { sourceFailure('云端应用市场列表', error); }
  for (const market of markets) {
    let marketName: string;
    try { marketName = identifier(market.name); } catch (error) { sourceFailure('云端应用市场配置', error); continue; }
    const models = new Map<string, TemplateModel>();
    for (const arch of architectures) {
      try {
        const remote = await readPages(`/console/enterprise/${enterpriseId}/cloud/markets/${marketName}/app-models`, { query_all: 'false', arch }, requestOptions);
        for (const raw of remote) {
          const model = templateModel(raw);
          const previous = models.get(model.id);
          models.set(model.id, previous ? { ...previous, versions: [...previous.versions, ...model.versions] } : model);
        }
      } catch (error) { sourceFailure(`云端应用市场 ${marketName}（${arch}）`, error); }
    }
    const verified = new Map<string, TemplateOption>();
    await eachBounded([...models.values()], async model => {
      try {
        // Keep the server's default query_all=false and its returned order,
        // exactly as SmartDeploy does. This endpoint does not serialize arch,
        // so join its first version to the catalog's explicit version arch.
        const defaults = await readPages(`/console/enterprise/${enterpriseId}/cloud/markets/${marketName}/app-models/${model.id}/versions`, {}, requestOptions);
        const version = defaults.length ? string(defaults[0].version) : '';
        const matching = model.versions.filter(item => item.version === version);
        if (version && matching.length && matching.every(item => compatible(item, architectures))) {
          verified.set(model.id, templateOption(model, version, marketName));
        }
      } catch (error) { sourceFailure(`云端模板 ${marketName}/${model.name}`, error); }
    });
    const marketVerified = [...models.keys()].map(id => verified.get(id)).filter((item): item is TemplateOption => Boolean(item));
    if (marketVerified.length) {
      templates.push(...marketVerified);
      onMarketProgress?.(templates);
    }
  }
  return { templates, failures };
}

/** Keep template model IDs separate from their source-qualified UI selection key. */
export async function loadTemplates(options: LoadTemplatesOptions = {}): Promise<TemplateOption[]> {
  const current = context();
  const requestOptions = { signal: options.signal };
  // Architecture is a cluster property. When a target team is not selected
  // yet, use an accessible team only to read the same current cluster's node
  // architectures; this does not choose the workflow's deployment target.
  const teamName = options.teamName ? identifier(options.teamName) : (await loadTeams(requestOptions))[0]?.teamName;
  if (!teamName) throw new Error('当前集群中没有可访问的团队，请先创建或开通团队');
  const archResponse = await consoleRequest(endpoint(`/console/teams/${teamName}/arch`, { region_name: current.regionName }), requestOptions);
  const archList = row(archResponse.data, '集群架构响应').list;
  if (!Array.isArray(archList) || !archList.length || archList.some(arch => arch !== 'amd64' && arch !== 'arm64')) {
    throw new Error('无法确认当前集群支持的应用架构');
  }
  const architectures = [...new Set(archList)] as string[];
  const result: TemplateOption[] = [];
  const failures: string[] = [];
  const sourceFailure = (label: string, error: unknown) => {
    if (isAbortFailure(error, options.signal)) throw error;
    failures.push(`${label}：${error instanceof Error ? error.message : '读取失败'}`);
  };
  const cloudCacheKey = `${current.enterpriseId}:${[...architectures].sort().join(',')}`;
  const cachedCloudEntry = options.cacheCloud ? cloudTemplateCache.get(cloudCacheKey) : undefined;
  const validCachedCloud = cachedCloudEntry && cachedCloudEntry.expiresAt > Date.now() ? cachedCloudEntry.templates : null;
  if (cachedCloudEntry && !validCachedCloud) cloudTemplateCache.delete(cloudCacheKey);
  // Local Console versions can store multi-arch model.arch as a comma-separated
  // value while applying an exact-match arch filter. Read visible models once
  // and filter their authoritative version architectures below.
  try {
    const local = await readPages(`/console/enterprise/${current.enterpriseId}/app-models`, {
      scope: '', is_complete: '1', need_install: 'true',
      ...(options.teamName ? { tenant_name: identifier(options.teamName) } : {}),
    }, requestOptions);
    const verified: (TemplateOption | undefined)[] = [];
    await eachBounded(local.map((raw, index) => ({ raw, index })), async ({ raw, index }) => {
      let model: TemplateModel | undefined;
      try {
        model = templateModel(raw);
        if (!model.versions.length) return;
        // Only these fields survive the read: detail DTOs may also contain
        // frozen app_template/environment data which must never reach the UI.
        const versions = (await readPages(`/console/enterprise/${current.enterpriseId}/app-model/${model.id}`, {}, requestOptions)).map(templateVersion);
        const version = localDefault(versions, architectures);
        if (version) verified[index] = templateOption(model, version);
      } catch (error) { sourceFailure(`本地模板 ${model?.name || '版本信息'}`, error); }
    });
    result.push(...verified.filter((item): item is TemplateOption => Boolean(item)));
  } catch (error) { sourceFailure('本地应用市场', error); }

  if (!validCachedCloud && result.length && !options.signal?.aborted) {
    options.onProgress?.(dedupeTemplates(result));
  }

  let cloudResult: CloudCatalogResult;
  if (validCachedCloud) {
    cloudResult = { templates: validCachedCloud, failures: [] };
  } else if (options.cacheCloud) {
    if (options.signal?.aborted) throw abortError(options.signal);
    let shared = cloudTemplateInFlight.get(cloudCacheKey);
    if (!shared) {
      shared = readCloudTemplates(current.enterpriseId, architectures, {})
        .then(loaded => {
          if (!loaded.failures.length) {
            cloudTemplateCache.set(cloudCacheKey, {
              templates: loaded.templates,
              expiresAt: Date.now() + CLOUD_CACHE_TTL_MS,
            });
          }
          return loaded;
        })
        .finally(() => {
          cloudTemplateInFlight.delete(cloudCacheKey);
        });
      cloudTemplateInFlight.set(cloudCacheKey, shared);
    }
    cloudResult = await raceAbort(shared, options.signal);
  } else {
    cloudResult = await readCloudTemplates(current.enterpriseId, architectures, requestOptions, cloudSoFar => {
      if (!options.signal?.aborted) {
        options.onProgress?.(dedupeTemplates([...result, ...cloudSoFar]));
      }
    });
  }

  result.push(...cloudResult.templates);
  failures.push(...cloudResult.failures);
  const available = dedupeTemplates(result);
  if (failures.length) throw new PartialTemplateCatalogError(available, failures);
  return available;
}

function requireRegion(regionName: string) {
  identifier(regionName);
  if (regionName !== context().regionName) throw new Error('目标集群与当前流水线所在集群不一致');
}
async function selectedTeam(teamName: string, regionName: string, options: MetadataOptions) {
  identifier(teamName);
  requireRegion(regionName);
  const team = (await loadTeams(options)).find(item => item.teamName === teamName);
  if (!team) throw new Error('当前集群中没有可访问的目标团队');
  return team;
}

export async function loadApplications(teamName: string, regionName: string, options: MetadataOptions = {}): Promise<ApplicationOption[]> {
  const team = await selectedTeam(teamName, regionName, options);
  const response = await consoleRequest(endpoint(`/console/teams/${team.teamName}/overview/groups`, { region_name: regionName }), options);
  return rows(row(response.data, '应用响应').list, '应用列表').map(app => ({
    id: identifier(app.group_id), name: string(app.group_name), teamId: team.id, regionName,
  }));
}

export async function loadDomains(teamName: string, regionName: string, appId: string, options: MetadataOptions = {}): Promise<DomainOption[]> {
  identifier(teamName);
  identifier(appId);
  requireRegion(regionName);
  const team = await selectedTeam(teamName, regionName, options);
  // The current gray-release API's historical domain_name parameter actually
  // selects an API Gateway route by name. Display its hosts, save the real route
  // identity, and never turn a visible URL into a guessed route identifier.
  const data = await readPages(`/console/api-gateway/v1/${team.teamName}/routes/http`, { region_name: regionName, appID: appId }, options);
  const result = data.filter(route => route.group_id == null || String(route.group_id) === appId).map(route => {
    const id = string(route.name);
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(id) || id.length > 253) throw new Error('应用路由标识无效');
    const match = row(route.match, '应用域名匹配规则');
    const hosts = match.hosts;
    if (!Array.isArray(hosts) || !hosts.length || hosts.some(host => typeof host !== 'string' || !host.trim())) {
      throw new Error('应用路由未提供可选域名');
    }
    const paths = Array.isArray(match.paths) ? match.paths.filter((path): path is string => typeof path === 'string') : [];
    const distinctPaths = paths.filter(path => path !== '/*' && path !== '/');
    return { id, name: `${hosts.join(', ')}${distinctPaths.length ? `（${distinctPaths.join(', ')}）` : ''}` };
  });
  return [...new Map(result.map(item => [item.id, item])).values()];
}

async function readLarkPages(path: string, body: Row, field: string, options: MetadataOptions): Promise<Row[]> {
  const result: Row[] = [];
  const seen = new Set<string>();
  let pageToken = '';
  for (let page = 1; page <= maxPages; page += 1) {
    const value = await pluginLookupRequest(path, { ...body, page_size: pageSize, ...(pageToken ? { page_token: pageToken } : {}) }, options);
    const data = row(value, '飞书目录响应');
    result.push(...rows(data[field], '飞书目录列表'));
    const pagination = row(data.page_response, '飞书目录分页');
    if (pagination.has_more !== true) return result;
    const next = string(pagination.page_token);
    if (!next || seen.has(next)) throw new Error('飞书目录分页未能继续，请重新加载');
    seen.add(next); pageToken = next;
  }
  throw new Error('飞书目录分页过多，请联系管理员');
}

/** Approval instance creation consumes open IDs, as does the directory API. */
export async function loadApprovers(options: MetadataOptions = {}): Promise<ApproverOption[]> {
  const queue = [{ id: '0', name: '根部门' }];
  const visited = new Set<string>();
  const employees = new Map<string, ApproverOption>();
  while (queue.length) {
    const department = queue.shift()!;
    if (visited.has(department.id)) continue;
    if (visited.size >= 500) throw new Error('飞书部门数量过多，请联系管理员');
    visited.add(department.id);
    const children = await readLarkPages('/api/v1/lark/departments', { parent_department_id: department.id, required_fields: ['name', 'department_id'] }, 'departments', options);
    for (const child of children) queue.push({ id: identifier(child.department_id), name: string(row(child.name, '部门名称').default_value) || string(child.department_id) });
    const members = await readLarkPages('/api/v1/lark/departments/employees', {
      department_id: department.id, only_active: true, required_fields: ['base_info.employee_id', 'base_info.name'],
    }, 'employees', options);
    for (const member of members) {
      const info = row(member.base_info, '审批人信息');
      const nameField = row(row(info.name, '审批人名称').name, '审批人名称');
      const id = identifier(member.open_id ?? info.employee_id);
      const name = string(nameField.default_value);
      if (!name) throw new Error('审批人名称不可用');
      if (!employees.has(id)) employees.set(id, { id, name, departmentName: department.name });
    }
  }
  return [...employees.values()];
}
