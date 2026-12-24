import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consoleRequest, getPluginRuntime, pluginLookupRequest } from './plugin-request';
import { clearTemplateCatalogCache, loadApplications, loadApprovers, loadDomains, loadTeams, loadTemplates, PartialTemplateCatalogError } from './pipeline-metadata';

vi.mock('./plugin-request', () => ({ consoleRequest: vi.fn(), pluginLookupRequest: vi.fn(), getPluginRuntime: vi.fn() }));
const consoleMock = vi.mocked(consoleRequest);
const lookupMock = vi.mocked(pluginLookupRequest);
const reply = (data: unknown) => ({ code: 200, data });
const localVersion = (version: string, arch = 'arm64', update_time = '2026-12-01T00:00:00Z') => ({ version, arch, update_time, is_complete: true });
const teams = [
  { tenant_id: 'tenant-dev', team_name: 'dev-team', team_alias: '开发团队', region_list: [{ region_name: 'arm', region_alias: 'ARM 集群' }] },
  { tenant_id: 'tenant-other', team_name: 'other-team', team_alias: '另一区域', region_list: [{ region_name: 'other', region_alias: '另一区域' }] },
];

beforeEach(() => {
  vi.resetAllMocks();
  clearTemplateCatalogCache();
  vi.mocked(getPluginRuntime).mockReturnValue({ enterpriseId: 'enterprise-test', regionName: 'arm' });
});

describe('original task selector metadata', () => {
  it('uses real tenant identities and filters teams to the plugin region', async () => {
    consoleMock.mockResolvedValue(reply({ bean: { list: teams, total_count: 2 } }));
    await expect(loadTeams()).resolves.toEqual([{ id: 'tenant-dev', teamName: 'dev-team', name: '开发团队', regions: [{ id: 'arm', name: 'ARM 集群', regionName: 'arm' }] }]);
    expect(consoleMock.mock.calls[0][0]).toContain('/console/enterprise/enterprise-test/teams?');
  });

  it('reads all team pages rather than hiding teams after the first page', async () => {
    consoleMock.mockResolvedValueOnce(reply({ bean: { list: [teams[0]], total_count: 2 } }))
      .mockResolvedValueOnce(reply({ bean: { list: [teams[1]], total_count: 2 } }));
    expect(await loadTeams()).toHaveLength(1);
    expect(consoleMock.mock.calls[1][0]).toContain('page=2');
  });

  it('loads real local and cloud templates and keeps identical IDs from different sources distinct', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/app-model/')) return reply({ list: [localVersion('1.0')], total: 1 });
      if (path.includes('/versions?')) return reply({ list: [{ version: '2.1' }] });
      if (path.includes('/cloud/markets/')) return reply({ list: [{ app_id: 'template-id', app_name: '云端数据库', versions: [{ app_version: '2.1', enable: true, arch: 'arm64' }] }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ ID: 5, name: 'enterprise', access_key: 'synthetic-must-not-retain' }] });
      return reply({ list: [{ app_id: 'template-id', app_name: '本地数据库', versions_info: [{ version: '1.0', is_complete: true, arch: 'arm64' }] }], total: 1 });
    });
    const result = await loadTemplates({ teamName: 'dev-team' });
    expect(result).toEqual([
      { id: 'template-id', key: 'local:template-id', name: '本地数据库', defaultAppName: '本地数据库', installFromCloud: false, versions: ['1.0'] },
      { id: 'template-id', key: 'cloud:enterprise:template-id', name: '云端数据库', defaultAppName: '云端数据库', installFromCloud: true, marketName: 'enterprise', versions: ['2.1'] },
    ]);
    expect(JSON.stringify(result)).not.toContain('synthetic-must-not-retain');
    expect(consoleMock.mock.calls.find(([path]) => path.includes('/app-models?'))?.[0]).toContain('tenant_name=dev-team');
    expect(consoleMock.mock.calls.find(([path]) => path.includes('/app-models?') && !path.includes('/cloud/'))?.[0]).toContain('is_complete=1');
    expect(consoleMock.mock.calls.find(([path]) => path.includes('/app-models?') && !path.includes('/cloud/'))?.[0]).toContain('need_install=true');
    expect(consoleMock.mock.calls.find(([path]) => path.includes('/cloud/markets/'))?.[0]).toContain('arch=arm64');
    expect(consoleMock.mock.calls.find(([path]) => path.includes('/cloud/markets/') && path.includes('/app-models?'))?.[0]).toContain('query_all=false');
  });

  it('does not offer templates without a completed installable version', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/arch?') ? reply({ list: ['arm64'] }) : path.includes('/teams?') ? reply({ bean: { list: teams, total_count: 2 } }) : path.includes('/cloud/markets') ? reply({ list: [] }) : reply({ list: [
      { app_id: 'draft', app_name: '草稿', versions_info: [{ version: 'draft', is_complete: false }] },
      { app_id: 'empty', app_name: '空模板', versions_info: [] },
    ], total: 2 }));
    await expect(loadTemplates()).resolves.toEqual([]);
  });

  it('uses authenticated region-scoped applications and never substitutes app names for IDs', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/teams?') ? reply({ bean: { list: teams, total_count: 2 } }) : reply({ list: [{ group_id: 18, group_name: '真实应用' }] }));
    await expect(loadApplications('dev-team', 'arm')).resolves.toEqual([{ id: '18', name: '真实应用', teamId: 'tenant-dev', regionName: 'arm' }]);
    expect(consoleMock.mock.calls[1][0]).toContain('/console/teams/dev-team/overview/groups?region_name=arm');
  });

  it('rejects cross-region application queries before any network request', async () => {
    await expect(loadApplications('dev-team', 'other')).rejects.toThrow(/集群/);
    expect(consoleMock).not.toHaveBeenCalled();
  });

  it('displays real route hosts while saving the gateway route identity required by gray release', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/teams?') ? reply({ bean: { list: teams, total_count: 2 } }) : reply({ list: [
      { name: 'real-route', match: { hosts: ['api.example.test:8443'] }, group_id: 18 },
      { name: 'real-route', match: { hosts: ['api.example.test:8443'] }, group_id: 18 },
      { name: 'foreign-route', match: { hosts: ['foreign.example.test'] }, group_id: 99 },
    ], bean: { total: 3 } }));
    await expect(loadDomains('dev-team', 'arm', '18')).resolves.toEqual([{ id: 'real-route', name: 'api.example.test:8443' }]);
    expect(consoleMock.mock.calls[1][0]).toContain('/api-gateway/v1/dev-team/routes/http?');
    expect(consoleMock.mock.calls[1][0]).toContain('appID=18');
  });

  it('preserves permission errors instead of inserting demo choices', async () => {
    consoleMock.mockRejectedValue(new Error('无权限'));
    await expect(loadTeams()).rejects.toThrow('无权限');
    await expect(loadTemplates()).rejects.toThrow('无权限');
  });

  it('refuses an incomplete page and malformed identifiers', async () => {
    consoleMock.mockResolvedValue(reply({ bean: { list: [], total_count: 1 } }));
    await expect(loadTeams()).rejects.toThrow(/分页/);
    await expect(loadDomains('../outside', 'arm', '18')).rejects.toThrow(/标识/);
  });

  it('propagates cancellation to every lookup request', async () => {
    const controller = new AbortController();
    consoleMock.mockResolvedValue(reply({ bean: { list: [], total_count: 0 } }));
    await loadTeams({ signal: controller.signal });
    expect(consoleMock).toHaveBeenCalledWith(expect.any(String), { signal: controller.signal });
  });

  it('loads real Lark departments and employee open IDs, deduplicating employees across departments', async () => {
    lookupMock.mockImplementation(async (path, body) => {
      if (path.endsWith('/departments')) return (body as Record<string, unknown>).parent_department_id === '0'
        ? { departments: [{ department_id: 'dep-1', name: { default_value: '研发' } }], page_response: { has_more: false } }
        : { departments: [], page_response: { has_more: false } };
      return { employees: [{ base_info: { employee_id: 'ou-real-user', name: { name: { default_value: '真实审批人' } } } }], page_response: { has_more: false } };
    });
    await expect(loadApprovers()).resolves.toEqual([{ id: 'ou-real-user', name: '真实审批人', departmentName: '根部门' }]);
    expect(lookupMock).toHaveBeenCalledWith('/api/v1/lark/departments/employees', expect.objectContaining({ department_id: 'dep-1', page_size: 100 }), {});
  });

  it('does not fabricate approvers when Lark is not configured', async () => {
    lookupMock.mockRejectedValue(new Error('飞书尚未配置'));
    await expect(loadApprovers()).rejects.toThrow('飞书尚未配置');
  });

  it('rejects a missing enterprise or region rather than querying another scope', async () => {
    vi.mocked(getPluginRuntime).mockReturnValue({ enterpriseId: '', regionName: 'arm' });
    await expect(loadTeams()).rejects.toThrow(/企业和集群/);
    expect(consoleMock).not.toHaveBeenCalled();
  });

  it('supports legacy tenant alias/name fields and an explicit region field', async () => {
    consoleMock.mockResolvedValue(reply({ bean: { list: [{ tenant_id: 'legacy-id', tenant_name: 'legacy-team', tenant_alias: '原团队', region: 'arm' }], total_count: 1 } }));
    await expect(loadTeams()).resolves.toEqual([{ id: 'legacy-id', teamName: 'legacy-team', name: '原团队', regions: [{ id: 'arm', regionName: 'arm', name: 'arm' }] }]);
  });

  it('rejects negative totals and malformed lists', async () => {
    consoleMock.mockResolvedValue(reply({ bean: { list: [], total_count: -1 } }));
    await expect(loadTeams()).rejects.toThrow(/分页数量/);
    consoleMock.mockResolvedValue(reply({ bean: { list: {} } }));
    await expect(loadTeams()).rejects.toThrow(/列表格式/);
  });

  it('rejects an unavailable selected team instead of guessing another one', async () => {
    consoleMock.mockResolvedValue(reply({ bean: { list: [], total_count: 0 } }));
    await expect(loadApplications('missing', 'arm')).rejects.toThrow(/可访问/);
    await expect(loadTemplates()).rejects.toThrow(/可访问/);
  });

  it('rejects unavailable cluster architecture and does not default ARM to amd64', async () => {
    consoleMock.mockResolvedValue(reply({ list: [] }));
    await expect(loadTemplates({ teamName: 'dev-team' })).rejects.toThrow(/架构/);
    expect(consoleMock).toHaveBeenCalledTimes(1);
  });

  it('requires explicit architecture on the default version rather than guessing from a template name', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/arch?') ? reply({ list: ['arm64'] }) : path.includes('/cloud/markets') ? reply({ list: [] }) : path.includes('/app-model/both?') ? reply({ list: [localVersion('arm')], total: 1 }) : path.includes('/app-model/unknown?') ? reply({ list: [{ version: '1', is_complete: true, update_time: '2026-12-01T00:00:00Z' }], total: 1 }) : reply({ list: [
      { app_id: 'both', app_name: '多架构模板', versions_info: [{ version: 'arm', arch: 'arm64' }, { version: 'x86', arch: 'amd64' }] },
      { app_id: 'unknown', app_name: '未知架构模板', versions_info: [{ version: '1' }] },
    ], total: 2 }));
    const result = await loadTemplates({ teamName: 'dev-team' });
    expect(result.map(item => ({ id: item.id, versions: item.versions }))).toEqual([{ id: 'both', versions: ['arm'] }]);
  });

  it('queries each architecture on mixed clusters and deduplicates cloud results by source', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['amd64', 'arm64'] });
      if (path.includes('/versions?')) return reply({ list: [{ version: '1.0' }] });
      if (path.includes('/cloud/markets/')) return reply({ list: [{ app_id: 'multi', app_name: '多架构应用', versions: [{ app_version: '1.0', arch: 'amd64,arm64' }] }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'enterprise' }] });
      return reply({ list: [], total: 0 });
    });
    expect(await loadTemplates({ teamName: 'dev-team' })).toHaveLength(1);
    const cloudCalls = consoleMock.mock.calls.filter(([path]) => path.includes('/app-models?')).map(([path]) => path).filter(path => path.includes('/cloud/'));
    expect(cloudCalls).toHaveLength(2);
    expect(cloudCalls[0]).toContain('arch=amd64'); expect(cloudCalls[1]).toContain('arch=arm64');
  });

  it('does not hide a cloud market failure behind a complete-looking list', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets/')) throw new Error('云端应用市场不可用');
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'enterprise' }] });
      return reply({ list: [], total: 0 });
    });
    await expect(loadTemplates({ teamName: 'dev-team' })).rejects.toThrow('云端应用市场不可用');
  });

  it('retains successful local templates and reports a failed cloud source explicitly', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/app-model/')) return reply({ list: [localVersion('1.0')], total: 1 });
      if (path.includes('/cloud/markets/')) throw new Error('云目录序列化失败');
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'enterprise' }] });
      return reply({ list: [{ app_id: 'local-ready', app_name: '本地可用模板', versions_info: [{ version: '1.0', arch: 'arm64' }] }], total: 1 });
    });
    let failure: unknown;
    try { await loadTemplates({ teamName: 'dev-team' }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PartialTemplateCatalogError);
    expect((failure as PartialTemplateCatalogError).availableTemplates.map(item => item.id)).toEqual(['local-ready']);
    expect((failure as Error).message).toContain('enterprise');
    expect((failure as Error).message).toContain('云目录序列化失败');
  });

  it('continues to read bound cloud markets when the local library fails', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/versions?')) return reply({ list: [{ version: '2.0' }] });
      if (path.includes('/cloud/markets/')) return reply({ list: [{ app_id: 'cloud-ready', app_name: '云端可用模板', versions: [{ app_version: '2.0', arch: 'arm64' }] }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'enterprise' }] });
      throw new Error('本地目录暂时不可用');
    });
    let failure: unknown;
    try { await loadTemplates({ teamName: 'dev-team' }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PartialTemplateCatalogError);
    expect((failure as PartialTemplateCatalogError).availableTemplates.map(item => item.key)).toEqual(['cloud:enterprise:cloud-ready']);
    expect((failure as Error).message).toContain('本地目录暂时不可用');
  });

  it('keeps an all-source failure distinguishable from an empty catalog', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/arch?') ? reply({ list: ['arm64'] }) : Promise.reject(new Error('目录服务不可用')));
    let failure: unknown;
    try { await loadTemplates({ teamName: 'dev-team' }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PartialTemplateCatalogError);
    expect((failure as PartialTemplateCatalogError).availableTemplates).toEqual([]);
    expect((failure as Error).message).toContain('目录服务不可用');
    expect((failure as Error).message).not.toContain('仍可选择');
  });

  it('keeps healthy cloud sources available when another bound cloud market fails', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets/broken/')) throw new Error('市场不可用');
      if (path.includes('/versions?')) return reply({ list: [{ version: '1.0' }] });
      if (path.includes('/cloud/markets/healthy/')) return reply({ list: [{ app_id: 'remote', app_name: '可用云应用', versions: [{ app_version: '1.0', arch: 'arm64' }] }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'broken' }, { name: 'healthy' }] });
      return reply({ list: [], total: 0 });
    });
    let failure: unknown;
    try { await loadTemplates({ teamName: 'dev-team' }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PartialTemplateCatalogError);
    expect((failure as PartialTemplateCatalogError).availableTemplates.map(item => item.key)).toEqual(['cloud:healthy:remote']);
    expect((failure as Error).message).toContain('broken');
  });

  it('propagates cancellation instead of classifying it as a partial catalog', async () => {
    const cancellation = new DOMException('stopped', 'AbortError');
    consoleMock.mockImplementation(async (path) => path.includes('/arch?') ? reply({ list: ['arm64'] }) : Promise.reject(cancellation));
    await expect(loadTemplates({ teamName: 'dev-team' })).rejects.toBe(cancellation);
    expect(consoleMock).toHaveBeenCalledTimes(2);
  });

  it('accepts actual generated route names containing domain dots and rejects missing hosts', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/teams?') ? reply({ bean: { list: teams, total_count: 2 } }) : reply({ list: [{ name: '41gre50f92-5000-default-api.example.test-ps-s', match: { hosts: ['api.example.test'] } }] }));
    expect((await loadDomains('dev-team', 'arm', '18'))[0].id).toBe('41gre50f92-5000-default-api.example.test-ps-s');
    consoleMock.mockImplementation(async (path) => path.includes('/teams?') ? reply({ bean: { list: teams, total_count: 2 } }) : reply({ list: [{ name: 'route', match: { hosts: [] } }] }));
    await expect(loadDomains('dev-team', 'arm', '18')).rejects.toThrow(/域名/);
  });

  it('follows directory pagination and rejects a repeated continuation token', async () => {
    lookupMock.mockResolvedValue({ departments: [], page_response: { has_more: true, page_token: 'repeat' } });
    await expect(loadApprovers()).rejects.toThrow(/分页未能继续/);
    expect(lookupMock).toHaveBeenCalledTimes(2);
  });

  it('does not replace a missing employee open ID with a different user ID', async () => {
    lookupMock.mockImplementation(async (path) => path.endsWith('/departments') ? { departments: [], page_response: { has_more: false } } : { employees: [{ user_id: 'different-id-type', base_info: { name: { name: { default_value: '员工' } } } }], page_response: { has_more: false } });
    await expect(loadApprovers()).rejects.toThrow(/标识/);
  });

  it('distinguishes user-facing route paths without displaying internal route identifiers', async () => {
    consoleMock.mockImplementation(async (path) => path.includes('/teams?') ? reply({ bean: { list: teams, total_count: 2 } }) : reply({ list: [
      { name: 'internal-route-1', match: { hosts: ['api.example.test'], paths: ['/v1/*'] } },
      { name: 'internal-route-2', match: { hosts: ['api.example.test'], paths: ['/v2/*'] } },
    ] }));
    expect(await loadDomains('dev-team', 'arm', '18')).toEqual([
      { id: 'internal-route-1', name: 'api.example.test（/v1/*）' },
      { id: 'internal-route-2', name: 'api.example.test（/v2/*）' },
    ]);
  });

  it('hides a local model whose default latest update is amd64 even when its older ARM version is listed first', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets')) return reply({ list: [] });
      if (path.includes('/app-model/')) return reply({ list: [
        { version: '99.0', arch: 'arm64', is_complete: true, update_time: '2026-10-01T00:00:00Z' },
        { version: '1.0', arch: 'amd64', is_complete: true, update_time: '2026-12-01T00:00:00Z' },
      ], total: 2 });
      return reply({ list: [{ app_id: 'mixed-local', app_name: '混合版本模板', versions_info: [
        { version: '99.0', arch: 'arm64', is_complete: true }, { version: '1.0', arch: 'amd64', is_complete: true },
      ] }], total: 1 });
    });
    await expect(loadTemplates({ teamName: 'dev-team' })).resolves.toEqual([]);
  });

  it('uses local update times rather than semantic version order when the actual default is ARM', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets')) return reply({ list: [] });
      if (path.includes('/app-model/')) return reply({ list: [
        { version: '99.0', arch: 'amd64', is_complete: true, update_time: '2026-10-01T00:00:00Z' },
        { version: '1.0', arch: 'arm64', is_complete: true, update_time: '2026-12-01T00:00:00Z' },
      ], total: 2 });
      return reply({ list: [{ app_id: 'latest-arm', app_name: '最新 ARM', versions_info: [
        { version: '99.0', arch: 'amd64' }, { version: '1.0', arch: 'arm64' },
      ] }], total: 1 });
    });
    const result = await loadTemplates({ teamName: 'dev-team' });
    expect(result.map(item => ({ id: item.id, versions: item.versions }))).toEqual([{ id: 'latest-arm', versions: ['1.0'] }]);
  });

  it('checks the cloud default versions endpoint rather than trusting an architecture-filtered model list', async () => {
    consoleMock.mockImplementation(async (path) => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/versions?')) return reply({ list: [{ version: 'new-x86' }, { version: 'old-arm' }] });
      if (path.includes('/cloud/markets/')) return reply({ list: [{ app_id: 'mixed-cloud', app_name: '混合云模板', versions: [
        { app_version: 'old-arm', arch: 'arm64' }, { app_version: 'new-x86', arch: 'amd64' },
      ] }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'enterprise' }] });
      return reply({ list: [], total: 0 });
    });
    await expect(loadTemplates({ teamName: 'dev-team' })).resolves.toEqual([]);
    const defaultsPath = consoleMock.mock.calls.find(([path]) => path.includes('/versions?'))?.[0];
    expect(defaultsPath).toContain('/app-models/mixed-cloud/versions?');
    expect(defaultsPath).not.toContain('query_all=true');
    expect(defaultsPath).not.toContain('arch=');
  });

  it.each([
    { label: 'incomplete latest', versions: [localVersion('old', 'arm64', '2026-10-01T00:00:00Z'), { ...localVersion('latest'), is_complete: false }] },
    { label: 'unknown update time', versions: [localVersion('old'), { ...localVersion('unknown'), update_time: '' }] },
    { label: 'ambiguous timestamp tie', versions: [localVersion('first'), localVersion('second')] },
    { label: 'unsupported component architecture', versions: [localVersion('mixed', 'arm64,amd64')] },
  ])('hides a local model with $label instead of offering an older fallback', async ({ versions }) => {
    consoleMock.mockImplementation(async path => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets')) return reply({ list: [] });
      if (path.includes('/app-model/')) return reply({ list: versions, total: versions.length });
      return reply({ list: [{ app_id: 'unsafe', app_name: '不能证明默认可用的模板', versions_info: [localVersion('old')] }], total: 1 });
    });
    await expect(loadTemplates({ teamName: 'dev-team' })).resolves.toEqual([]);
  });

  it.each([
    { label: 'architecture not present in model response', defaults: [{ version: 'unlisted' }], versions: [{ app_version: 'older', arch: 'arm64' }], expected: [] },
    { label: 'disabled first version', defaults: [{ version: 'disabled' }, { version: 'older' }], versions: [{ app_version: 'disabled', arch: 'arm64', enable: false }, { app_version: 'older', arch: 'arm64' }], expected: [] },
    { label: 'default ARM version after an older x86 catalog entry', defaults: [{ version: 'latest-arm' }, { version: 'older-x86' }], versions: [{ app_version: 'older-x86', arch: 'amd64' }, { app_version: 'latest-arm', arch: 'arm64' }], expected: ['latest-arm'] },
  ])('checks cloud $label using the authoritative default order', async ({ defaults, versions, expected }) => {
    consoleMock.mockImplementation(async path => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/versions?')) return reply({ list: defaults });
      if (path.includes('/cloud/markets/')) return reply({ list: [{ app_id: 'cloud-model', app_name: '云模板', versions }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'enterprise' }] });
      return reply({ list: [], total: 0 });
    });
    const result = await loadTemplates({ teamName: 'dev-team' });
    expect(result.flatMap(item => item.versions)).toEqual(expected);
  });

  it('preserves other proven models when one model detail lookup fails', async () => {
    consoleMock.mockImplementation(async path => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets')) return reply({ list: [] });
      if (path.includes('/app-model/broken?')) throw new Error('版本详情无法读取');
      if (path.includes('/app-model/healthy?')) return reply({ list: [{ ...localVersion('real-default'), app_template: 'synthetic-private-template' }], total: 1 });
      return reply({ list: ['broken', 'healthy'].map(id => ({ app_id: id, app_name: id, versions_info: [localVersion('list-order')] })), total: 2 });
    });
    let failure: unknown;
    try { await loadTemplates({ teamName: 'dev-team' }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(PartialTemplateCatalogError);
    expect((failure as PartialTemplateCatalogError).availableTemplates.map(item => ({ id: item.id, versions: item.versions }))).toEqual([{ id: 'healthy', versions: ['real-default'] }]);
    expect((failure as Error).message).toContain('版本详情无法读取');
    expect(JSON.stringify(failure)).not.toContain('synthetic-private-template');
  });

  it('bounds model version detail reads to five concurrent requests', async () => {
    let pending = 0;
    let maximum = 0;
    consoleMock.mockImplementation(async path => {
      if (path.includes('/arch?')) return reply({ list: ['arm64'] });
      if (path.includes('/cloud/markets')) return reply({ list: [] });
      if (path.includes('/app-model/')) {
        pending += 1; maximum = Math.max(maximum, pending);
        await new Promise(resolve => setTimeout(resolve, 0));
        pending -= 1;
        return reply({ list: [localVersion('1.0', 'arm64', '2026-12-01 00:00:00')], total: 1 });
      }
      return reply({ list: Array.from({ length: 12 }, (_, index) => ({ app_id: `model-${index}`, app_name: `模板 ${index}`, versions_info: [localVersion('1.0')] })), total: 12 });
    });
    expect(await loadTemplates({ teamName: 'dev-team' })).toHaveLength(12);
    expect(maximum).toBe(5);
  });

  it('emits local templates via onProgress immediately before slow cloud market requests finish', async () => {
    let releaseCloud!: () => void;
    const cloudGate = new Promise<void>(resolve => { releaseCloud = resolve; });
    const progressSnapshots: string[][] = [];

    consoleMock.mockImplementation(async path => {
      if (path.includes('/arch?')) return reply({ list: ['amd64'] });
      if (path.includes('/app-model/')) return reply({ list: [localVersion('1.0.0', 'amd64')], total: 1 });
      if (path.includes('/versions?')) {
        await cloudGate;
        return reply({ list: [{ version: '2.0.0' }] });
      }
      if (path.includes('/cloud/markets/')) return reply({ list: [{ app_id: 'cloud-mysql', app_name: 'Mysql', versions: [{ app_version: '2.0.0', enable: true, arch: 'amd64' }] }], total: 1 });
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'RainbondMarket' }] });
      return reply({ list: [{ app_id: 'demo-id', app_name: 'demo', versions_info: [{ version: '1.0.0', is_complete: true, arch: 'amd64' }] }], total: 1 });
    });

    const pending = loadTemplates({
      teamName: 'dev-team',
      onProgress: items => progressSnapshots.push(items.map(item => item.key)),
    });

    await vi.waitFor(() => {
      expect(progressSnapshots).toContainEqual(['local:demo-id']);
    });

    releaseCloud();
    const finalTemplates = await pending;
    expect(finalTemplates.map(item => item.key)).toEqual(['local:demo-id', 'cloud:RainbondMarket:cloud-mysql']);
  });

  it('reuses cached cloud catalog when cacheCloud is enabled while keeping local templates fresh and never caching cloud failures', async () => {
    let localModels = [{ app_id: 'demo-1', app_name: 'demo-1', versions_info: [{ version: '1.0.0', is_complete: true, arch: 'amd64' }] }];
    let cloudShouldFail = true;
    let cloudVersionCalls = 0;

    consoleMock.mockImplementation(async path => {
      if (path.includes('/arch?')) return reply({ list: ['amd64'] });
      if (path.includes('/app-model/')) return reply({ list: [localVersion('1.0.0', 'amd64')], total: 1 });
      if (path.includes('/versions?')) {
        cloudVersionCalls += 1;
        return reply({ list: [{ version: '2.0.0' }] });
      }
      if (path.includes('/cloud/markets/')) {
        if (cloudShouldFail) throw new Error('云端暂时超时');
        return reply({ list: [{ app_id: 'cloud-redis', app_name: 'Redis', versions: [{ app_version: '2.0.0', enable: true, arch: 'amd64' }] }], total: 1 });
      }
      if (path.includes('/cloud/markets')) return reply({ list: [{ name: 'RainbondMarket' }] });
      return reply({ list: localModels, total: localModels.length });
    });

    await expect(loadTemplates({ teamName: 'dev-team', cacheCloud: true })).rejects.toThrow(PartialTemplateCatalogError);
    expect(cloudVersionCalls).toBe(0);

    cloudShouldFail = false;
    const firstSuccess = await loadTemplates({ teamName: 'dev-team', cacheCloud: true });
    expect(firstSuccess.map(item => item.key)).toEqual(['local:demo-1', 'cloud:RainbondMarket:cloud-redis']);
    expect(cloudVersionCalls).toBe(1);

    localModels = [
      ...localModels,
      { app_id: 'demo-2', app_name: 'demo-2', versions_info: [{ version: '1.0.0', is_complete: true, arch: 'amd64' }] },
    ];
    const secondSuccess = await loadTemplates({ teamName: 'dev-team', cacheCloud: true });
    expect(secondSuccess.map(item => item.key)).toEqual([
      'local:demo-1',
      'local:demo-2',
      'cloud:RainbondMarket:cloud-redis',
    ]);
    expect(cloudVersionCalls).toBe(1);
  });
});
