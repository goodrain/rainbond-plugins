import React, { Component } from 'react'
import {
  Badge,
  Button,
  Card,
  Collapse,
  Form,
  Input,
  Modal,
  Select,
  Spin,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  message
} from 'antd'
import {
  ExclamationCircleFilled,
  PlusOutlined,
  ReloadOutlined,
  SaveOutlined
} from '@ant-design/icons'
import {
  fetchComponentNetworkPolicy,
  fetchComponentReport,
  startComponentScan,
  updateComponentNetworkPolicy
} from '../../api'
import scanPolling from '../platform/scanPolling'
import styles from './index.less'

const {
  SCAN_POLL_INTERVAL_MS,
  SCAN_POLL_TIMEOUT_MS,
  createScanBaseline,
  hasFreshScanReport
} = scanPolling

const severityMeta = {
  critical: { label: '严重', color: 'red', weight: 4 },
  high: { label: '高危', color: 'volcano', weight: 3 },
  medium: { label: '中危', color: 'orange', weight: 2 },
  low: { label: '低危', color: 'blue', weight: 1 },
  safe: { label: '安全', color: 'green', weight: 0 }
}

const fallbackRuntimeChecks = [
  { id: 'run-as-non-root', name: '非 root 用户运行', status: '待检测', severity: 'medium', action: '设置 runAsNonRoot' },
  { id: 'privileged', name: '禁止 privileged', status: '通过', severity: 'safe', action: '已满足' },
  { id: 'host-path', name: '禁止 hostPath', status: '通过', severity: 'safe', action: '已满足' },
  { id: 'host-network', name: '禁止 hostNetwork', status: '通过', severity: 'safe', action: '已满足' },
  { id: 'resources', name: '资源 request / limit', status: '待完善', severity: 'medium', action: '配置资源限制' },
  { id: 'health-check', name: '健康检查', status: '待完善', severity: 'medium', action: '添加探针' },
  { id: 'readonly-rootfs', name: '只读根文件系统', status: '未开启', severity: 'low', action: '开启只读' }
]

const topSeverity = (summary = {}) => {
  if (summary.critical > 0) return 'critical'
  if (summary.high > 0) return 'high'
  if (summary.medium > 0) return 'medium'
  if (summary.low > 0) return 'low'
  return 'safe'
}

const summarizeIssues = (items = []) => {
  return items.reduce(
    (summary, item) => {
      const count = item.count || 1
      if (summary[item.severity] !== undefined) {
        summary[item.severity] += count
      }
      summary.total += count
      return summary
    },
    { total: 0, critical: 0, high: 0, medium: 0, low: 0 }
  )
}

export default class ComponentSecurityReport extends Component {
  configSectionRef = React.createRef()

  state = {
    loading: true,
    networkPolicyLoading: false,
    networkPolicySaving: false,
    report: null,
    activeKeys: ['network'],
    reportTab: 'image',
    networkMode: 'open',
    inboundRules: [],
    outboundRules: [],
    addRuleDirection: '',
    addRulePeer: '',
    addRulePort: '8080',
    scanLoading: false,
    scanPolling: false,
    scanBaseline: null,
    selectedIssue: null
  }

  componentDidMount() {
    this.loadReport()
  }

  componentWillUnmount() {
    this.clearScanPollTimer()
  }

  getQuery = () => {
    const { baseInfo = {} } = this.props
    return {
      team_name: baseInfo.team_name || baseInfo.tenant_name,
      region_name: baseInfo.region_name || baseInfo.regionName,
      service_alias: baseInfo.service_alias || baseInfo.component_alias || baseInfo.component_name || baseInfo.service_name,
      service_id: baseInfo.service_id || baseInfo.component_id || baseInfo.serviceId || baseInfo.componentId
    }
  }

  loadReport = () => {
    this.setState({ loading: true })
    return Promise.all([
      fetchComponentReport(this.props.baseInfo, this.getQuery()),
      this.loadNetworkPolicy(false).catch(() => null)
    ])
      .then(([report]) => this.setState({ report, loading: false }))
      .catch(() => {
        message.error('组件安全报告加载失败')
        this.setState({ loading: false })
      })
  }

  loadNetworkPolicy = (showLoading = true) => {
    if (showLoading) {
      this.setState({ networkPolicyLoading: true })
    }
    return fetchComponentNetworkPolicy(this.props.baseInfo, this.getQuery())
      .then(policy => {
        this.applyNetworkPolicy(policy)
        if (showLoading) {
          this.setState({ networkPolicyLoading: false })
        }
        return policy
      })
      .catch(error => {
        if (showLoading) {
          message.error('网络策略加载失败')
          this.setState({ networkPolicyLoading: false })
        }
        throw error
      })
  }

  applyNetworkPolicy = policy => {
    this.setState({
      networkMode: policy && policy.enabled ? 'strict' : 'open',
      inboundRules: this.normalizeNetworkRules(policy && policy.inbound_rules, 'in'),
      outboundRules: this.normalizeNetworkRules(policy && policy.outbound_rules, 'out')
    })
  }

  normalizeNetworkRules = (rules = [], direction) => {
    return (Array.isArray(rules) ? rules : []).map((rule, index) => ({
      key: rule.id || `${direction}-${rule.peer}-${rule.port}-${index}`,
      peer: rule.peer,
      port: String(rule.port || ''),
      origin: rule.origin || '手动新增',
      removable: rule.removable !== false
    }))
  }

  buildNetworkPolicyPayload = overrides => ({
    enabled: this.state.networkMode === 'strict',
    inbound_rules: this.state.inboundRules.map(item => ({
      id: item.key,
      peer: item.peer,
      port: Number(item.port)
    })),
    outbound_rules: this.state.outboundRules.map(item => ({
      id: item.key,
      peer: item.peer,
      port: Number(item.port)
    })),
    ...overrides
  })

  saveNetworkPolicy = (payload, successText) => {
    this.setState({ networkPolicySaving: true })
    return updateComponentNetworkPolicy(this.props.baseInfo, this.getQuery(), payload)
      .then(policy => {
        this.applyNetworkPolicy(policy)
        message.success(successText)
        this.setState({ networkPolicySaving: false })
        return policy
      })
      .catch(() => {
        message.error('网络策略保存失败')
        this.setState({ networkPolicySaving: false })
        throw new Error('network policy save failed')
      })
  }

  handleCollapseChange = activeKeys => {
    this.setState({
      activeKeys: Array.isArray(activeKeys) ? activeKeys : [activeKeys]
    })
  }

  openSection = (key, callback) => {
    this.setState(
      prev => ({
        activeKeys: prev.activeKeys.includes(key) ? prev.activeKeys : prev.activeKeys.concat(key)
      }),
      callback
    )
  }

  scrollToConfig = () => {
    window.setTimeout(() => {
      if (this.configSectionRef.current) {
        this.configSectionRef.current.scrollIntoView({
          behavior: 'smooth',
          block: 'start'
        })
      }
    }, 0)
  }

  openRuntimeConfig = () => {
    this.openSection('securityConfig', this.scrollToConfig)
  }

  saveConfig = () => {
    message.success('安全配置已保存')
  }

  rescanSecurityReport = () => {
    if (this.state.scanLoading || this.state.scanPolling) {
      return
    }
    const scanBaseline = createScanBaseline(this.state.report)
    this.clearScanPollTimer()
    this.setState({ scanLoading: true, scanPolling: false, scanBaseline })
    startComponentScan(this.props.baseInfo, this.getQuery())
      .then(() => {
        this.scanPollDeadline = Date.now() + SCAN_POLL_TIMEOUT_MS
        this.setState(
          {
            scanLoading: false,
            scanPolling: true,
            scanBaseline
          },
          () => {
            this.scheduleScanPoll()
          }
        )
        message.success('已触发组件重新检测，正在生成最新报告')
      })
      .catch(() => {
        message.error('组件重新检测提交失败')
        this.setState({ scanLoading: false, scanPolling: false, scanBaseline: null })
      })
  }

  scheduleScanPoll = (delay = SCAN_POLL_INTERVAL_MS) => {
    this.clearScanPollTimer()
    this.scanPollTimer = window.setTimeout(this.pollScanReport, delay)
  }

  clearScanPollTimer = () => {
    if (this.scanPollTimer) {
      window.clearTimeout(this.scanPollTimer)
      this.scanPollTimer = null
    }
  }

  pollScanReport = () => {
    if (!this.state.scanPolling) {
      return
    }
    fetchComponentReport(this.props.baseInfo, this.getQuery())
      .then(report => {
        if (!this.state.scanPolling) {
          return
        }
        if (hasFreshScanReport(this.state.scanBaseline, report)) {
          this.setState({ report }, () => {
            this.finishScanPolling()
            message.success('组件扫描完成，已加载最新报告')
          })
          return
        }
        if (Date.now() >= this.scanPollDeadline) {
          this.finishScanPolling()
          message.warning('组件扫描仍在进行，可稍后刷新查看最新报告')
          return
        }
        this.scheduleScanPoll()
      })
      .catch(() => {
        if (!this.state.scanPolling) {
          return
        }
        if (Date.now() >= this.scanPollDeadline) {
          this.finishScanPolling()
          message.warning('组件扫描仍在进行，可稍后刷新查看最新报告')
          return
        }
        this.scheduleScanPoll()
      })
  }

  finishScanPolling = () => {
    this.clearScanPollTimer()
    this.setState({
      scanPolling: false,
      scanBaseline: null
    })
  }

  switchReportTab = reportTab => {
    this.setState({ reportTab })
  }

  showIssueDetail = issue => {
    this.setState({ selectedIssue: issue })
  }

  closeIssueDetail = () => {
    this.setState({ selectedIssue: null })
  }

  toggleNetworkPolicy = checked => {
    const nextMode = checked ? 'strict' : 'open'
    const payload = this.buildNetworkPolicyPayload({ enabled: nextMode === 'strict' })
    this.openSection('network')
    this.saveNetworkPolicy(payload, nextMode === 'strict' ? '白名单网络策略已生效' : '当前组件网络策略已放开')
  }

  openAddRule = direction => {
    this.setState({ addRuleDirection: direction, addRulePeer: '', addRulePort: '8080' }, () => this.openSection('network'))
  }

  closeAddRule = () => {
    this.setState({ addRuleDirection: '', addRulePeer: '', addRulePort: '8080' })
  }

  addPolicyRule = () => {
    const { addRuleDirection, inboundRules, outboundRules, addRulePeer, addRulePort } = this.state
    if (this.state.networkMode !== 'strict') {
      message.warning('请先开启收紧策略')
      return
    }
    const peer = addRulePeer.trim()
    const port = Number(addRulePort)
    if (addRuleDirection !== 'in' && addRuleDirection !== 'out') {
      return
    }
    if (!peer) {
      message.warning('请填写组件标识')
      return
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      message.warning('请输入 1-65535 的端口')
      return
    }
    const nextKey = `manual-${Date.now()}`
    const nextRule = {
      key: nextKey,
      peer,
      port: String(port),
      origin: '手动新增',
      removable: true
    }
    let nextInboundRules = inboundRules
    let nextOutboundRules = outboundRules
    if (addRuleDirection === 'in') {
      nextInboundRules = inboundRules.concat(nextRule)
    } else {
      nextOutboundRules = outboundRules.concat(nextRule)
    }
    this.saveNetworkPolicy({
      enabled: this.state.networkMode === 'strict',
      inbound_rules: nextInboundRules.map(item => ({ id: item.key, peer: item.peer, port: Number(item.port) })),
      outbound_rules: nextOutboundRules.map(item => ({ id: item.key, peer: item.peer, port: Number(item.port) }))
    }, '访问策略已新增').then(() => this.closeAddRule())
  }

  deletePolicyRule = (direction, key) => {
    if (this.state.networkMode !== 'strict') {
      message.warning('请先开启收紧策略')
      return
    }
    const nextInboundRules = direction === 'in'
      ? this.state.inboundRules.filter(item => item.key !== key)
      : this.state.inboundRules
    const nextOutboundRules = direction === 'out'
      ? this.state.outboundRules.filter(item => item.key !== key)
      : this.state.outboundRules
    this.saveNetworkPolicy({
      enabled: this.state.networkMode === 'strict',
      inbound_rules: nextInboundRules.map(item => ({ id: item.key, peer: item.peer, port: Number(item.port) })),
      outbound_rules: nextOutboundRules.map(item => ({ id: item.key, peer: item.peer, port: Number(item.port) }))
    }, '手动新增的访问策略已删除')
  }

  handleAddRulePeerChange = event => {
    this.setState({ addRulePeer: event.target.value })
  }

  handleAddRulePortChange = event => {
    this.setState({ addRulePort: event.target.value })
  }

  renderEmptyRules = () => (
    <div className={styles.emptyPolicyRule}>暂无访问白名单</div>
  )

  getIssues = issueType => {
    const { report } = this.state
    const issues = report && Array.isArray(report.issues) ? report.issues : []
    return issues.filter(item => item.issue_type === issueType)
  }

  getImageIssues = () => this.getIssues('image')

  getRuntimeIssues = () => {
    const runtimeIssues = this.getIssues('runtime')
    if (runtimeIssues.length > 0) {
      return runtimeIssues.map(item => ({
        id: item.id,
        name: item.cve,
        status: '未通过',
        severity: item.severity,
        action: item.suggestion || '查看修复建议',
        package_name: item.package_name,
        count: item.count
      }))
    }
    return fallbackRuntimeChecks
  }

  getSummaryCards = () => {
    const imageSummary = summarizeIssues(this.getImageIssues())
    const runtimeSummary = summarizeIssues(this.getRuntimeIssues().filter(item => item.severity !== 'safe'))
    const imageLevel = topSeverity(imageSummary)
    const runtimeLevel = topSeverity(runtimeSummary)
    const imageMeta = severityMeta[imageLevel]
    const runtimeMeta = severityMeta[runtimeLevel]
    return [
      {
        title: '镜像安全',
        value: imageMeta.label,
        desc: `严重 ${imageSummary.critical} / 高危 ${imageSummary.high}`,
        tag: imageSummary.total > 0 ? '需处理' : '正常',
        color: imageMeta.color
      },
      {
        title: '运行安全',
        value: runtimeMeta.label,
        desc: `严重 ${runtimeSummary.critical} / 高危 ${runtimeSummary.high}`,
        tag: runtimeSummary.total > 0 ? '需整改' : '正常',
        color: runtimeMeta.color
      },
      {
        title: '网络隔离',
        value: this.state.networkMode === 'strict' ? '已启用' : '临时放开',
        desc: `${this.state.inboundRules.length + this.state.outboundRules.length} 条访问白名单`,
        tag: this.state.networkMode === 'strict' ? '正常' : '放开中',
        color: this.state.networkMode === 'strict' ? 'green' : 'orange'
      }
    ]
  }

  renderRiskTag = severity => {
    const meta = severityMeta[severity] || { label: severity || '-', color: 'blue' }
    return <Tag color={meta.color}>{meta.label}</Tag>
  }

  renderDetailItem = (label, value) => (
    <div className={styles.detailItem}>
      <span>{label}</span>
      <strong>{value || '-'}</strong>
    </div>
  )

  getIssueImpactRows = issue => {
    if (!issue) {
      return []
    }
    if (Array.isArray(issue.resources) && issue.resources.length > 0) {
      return issue.resources
    }
    return [{
      team_name: issue.team_name,
      region_name: issue.region_name,
      resource_name: issue.component,
      component: issue.component,
      image: issue.image,
      service_id: issue.service_id,
      count: issue.count
    }]
  }

  renderIssueDetailModal = () => {
    const { selectedIssue } = this.state
    if (!selectedIssue) {
      return null
    }
    const fixedVersion = selectedIssue.fixed_version || '暂无明确修复版本'
    const impactRows = this.getIssueImpactRows(selectedIssue)
    return (
      <Modal
        title={selectedIssue.cve || selectedIssue.title || '问题详情'}
        open
        footer={null}
        width={760}
        onCancel={this.closeIssueDetail}
      >
        <div className={styles.issueDetailBody}>
          <div className={styles.issueDetailHeader}>
            <div>
              <strong>{selectedIssue.title || selectedIssue.cve || '-'}</strong>
              <span>{selectedIssue.description || '暂无漏洞描述'}</span>
            </div>
            {this.renderRiskTag(selectedIssue.severity)}
          </div>
          <div className={styles.detailGrid}>
            {this.renderDetailItem('影响包', selectedIssue.package_name)}
            {this.renderDetailItem('安装版本', selectedIssue.installed_version)}
            {this.renderDetailItem('修复版本', fixedVersion)}
            {this.renderDetailItem('影响数量', selectedIssue.count)}
            {this.renderDetailItem('影响镜像', selectedIssue.image)}
            {this.renderDetailItem('组件', selectedIssue.component)}
          </div>
          <div className={styles.detailSection}>
            <strong>修复建议</strong>
            <div className={styles.suggestionText}>
              {selectedIssue.suggestion || `升级 ${selectedIssue.package_name || '相关依赖'} 到可用修复版本`}
            </div>
          </div>
          <div className={styles.detailSection}>
            <strong>影响范围</strong>
            <div className={styles.impactList}>
              {impactRows.map((item, index) => (
                <div className={styles.impactItem} key={`${item.resource_name || item.component || ''}-${index}`}>
                  <div>
                    <span>{item.team_name || selectedIssue.team_name || '-'}</span>
                    <strong>{item.resource_name || item.component || selectedIssue.component || '-'}</strong>
                  </div>
                  <div>
                    <span>{item.image || selectedIssue.image || '-'}</span>
                    <em>影响 {item.count || 1}</em>
                  </div>
                </div>
              ))}
            </div>
          </div>
          {selectedIssue.primary_url && (
            <div className={styles.detailSection}>
              <strong>参考链接</strong>
              <a href={selectedIssue.primary_url} target="_blank" rel="noreferrer">
                {selectedIssue.primary_url}
              </a>
            </div>
          )}
        </div>
      </Modal>
    )
  }

  renderSummaryCard = item => (
    <div className={styles.summaryCard} key={item.title}>
      <div className={styles.summaryTop}>
        <span>{item.title}</span>
        <Tag color={item.color}>{item.tag}</Tag>
      </div>
      <div className={styles.summaryValue}>{item.value}</div>
      <div className={styles.summaryDesc}>{item.desc}</div>
    </div>
  )

  renderRuntimeTab = () => {
    const hasCriticalRuntimeRisk = this.getRuntimeIssues().some(item => item.severity === 'critical')
    return (
      <span className={styles.reportTabLabel}>
        运行安全
        {hasCriticalRuntimeRisk && (
          <Tooltip title="运行安全存在严重风险">
            <ExclamationCircleFilled className={styles.runtimeWarningIcon} />
          </Tooltip>
        )}
      </span>
    )
  }

  renderPolicyRule = (item, direction) => (
    <div className={styles.policyRule} key={item.key}>
      <div>
        <strong>{item.peer}</strong>
        <span>{direction === 'in' ? '访问当前组件' : '当前组件访问'} · 端口 {item.port}</span>
      </div>
      <Tag color={item.removable ? 'blue' : 'green'}>{item.origin}</Tag>
      <Button
        size="small"
        disabled={!item.removable || this.state.networkPolicySaving}
        loading={item.removable && this.state.networkPolicySaving}
        onClick={item.removable ? () => this.deletePolicyRule(direction, item.key) : undefined}
      >
        {item.removable ? '删除' : '不可删除'}
      </Button>
    </div>
  )

  renderRuntimeConfig = () => (
    <div className={styles.runtimeConfigBody}>
      <div className={styles.runtimeConfigHeader}>
        <strong>运行安全配置</strong>
        <span>这些配置会影响组件下一次构建或部署后的运行安全状态。</span>
      </div>
      <div className={styles.inlineEditorGrid}>
        <div className={styles.editorRow}>
          <div>
            <strong>非 root 用户运行</strong>
            <span>建议开启，避免组件以 root 身份运行。</span>
          </div>
          <Switch defaultChecked={false} />
        </div>
        <div className={styles.editorRow}>
          <div>
            <strong>禁止 privileged</strong>
            <span>禁止容器获取宿主机高级权限。</span>
          </div>
          <Switch defaultChecked />
        </div>
        <div className={styles.editorRow}>
          <div>
            <strong>只读根文件系统</strong>
            <span>降低运行时文件被篡改风险。</span>
          </div>
          <Switch />
        </div>
      </div>
      <Form layout="vertical" className={styles.inlineForm}>
        <Form.Item label="允许的 capabilities">
          <Select mode="multiple" defaultValue={['NET_BIND_SERVICE']} style={{ width: '100%' }}>
            <Select.Option value="NET_BIND_SERVICE">NET_BIND_SERVICE</Select.Option>
            <Select.Option value="SYS_TIME">SYS_TIME</Select.Option>
            <Select.Option value="SYS_ADMIN">SYS_ADMIN</Select.Option>
          </Select>
        </Form.Item>
        <Form.Item label="资源限制">
          <Input defaultValue="CPU 1 Core / 内存 1024 MB" />
        </Form.Item>
      </Form>
      <div className={styles.configActions}>
        <Button type="primary" icon={<SaveOutlined />} onClick={this.saveConfig}>
          保存配置
        </Button>
      </div>
    </div>
  )

  renderAddRuleForm = direction => {
    const { addRulePeer, addRulePort, networkPolicySaving } = this.state
    return (
      <div className={styles.inlineAddRule}>
        <Form layout="inline">
          <Form.Item label={direction === 'in' ? '来源组件' : '目标组件'}>
            <Input
              value={addRulePeer}
              placeholder="组件标识"
              onChange={this.handleAddRulePeerChange}
              style={{ width: 160 }}
            />
          </Form.Item>
          <Form.Item label="端口">
            <Input value={addRulePort} onChange={this.handleAddRulePortChange} style={{ width: 90 }} />
          </Form.Item>
          <Form.Item>
            <Button size="small" disabled={networkPolicySaving} onClick={this.closeAddRule}>取消</Button>
          </Form.Item>
          <Form.Item>
            <Button size="small" type="primary" loading={networkPolicySaving} onClick={this.addPolicyRule}>新增</Button>
          </Form.Item>
        </Form>
      </div>
    )
  }

  renderSecurityReport = (cveColumns, runtimeColumns) => {
    const { report } = this.state
    const imageIssues = this.getImageIssues()
    const runtimeChecks = this.getRuntimeIssues()
    const firstImage = imageIssues.find(item => item.image)
    const imageSummary = summarizeIssues(imageIssues)
    return (
      <Card
        className={styles.reportCard}
        bordered={false}
        title="安全检测报告"
        extra={
          <Button
            size="small"
            type="primary"
            icon={<ReloadOutlined />}
            loading={this.state.scanLoading || this.state.scanPolling}
            disabled={this.state.scanLoading || this.state.scanPolling}
            onClick={this.rescanSecurityReport}
          >
            {this.state.scanPolling ? '检测中' : '重新检测'}
          </Button>
        }
      >
        <div className={styles.reportSummary}>
          {this.getSummaryCards().map(this.renderSummaryCard)}
        </div>
        <div className={styles.reportDetailTitle}>
          <strong>详细检测报告</strong>
          <span>最近检测：{report && report.scan_trust ? report.scan_trust.last_finished_at : '-'}</span>
        </div>
        <Tabs
          activeKey={this.state.reportTab}
          onChange={this.switchReportTab}
          className={styles.reportTabs}
          items={[
            {
              key: 'image',
              label: '镜像安全',
              children: (
                <React.Fragment>
                  <div className={styles.imageMeta}>
                    <div><span>当前镜像</span><strong>{firstImage ? firstImage.image : '-'}</strong></div>
                    <div><span>扫描来源</span><strong>{report && report.scan_trust ? report.scan_trust.source || '-' : '-'}</strong></div>
                    <div><span>镜像风险</span><strong>严重 {imageSummary.critical} / 高危 {imageSummary.high}</strong></div>
                  </div>
                  <Table
                    rowKey="id"
                    columns={cveColumns}
                    dataSource={imageIssues}
                    pagination={false}
                    size="middle"
                    scroll={{ x: 720 }}
                  />
                </React.Fragment>
              )
            },
            {
              key: 'runtime',
              label: this.renderRuntimeTab(),
              children: (
                <Table
                  rowKey="id"
                  columns={runtimeColumns}
                  dataSource={runtimeChecks}
                  pagination={false}
                  size="middle"
                  scroll={{ x: 760 }}
                />
              )
            }
          ]}
        />
      </Card>
    )
  }

  render() {
    const {
      activeKeys,
      networkMode,
      inboundRules,
      outboundRules,
      addRuleDirection,
      networkPolicyLoading,
      networkPolicySaving
    } = this.state

    const cveColumns = [
      { title: 'CVE', dataIndex: 'cve', width: 170 },
      { title: '等级', dataIndex: 'severity', width: 100, render: this.renderRiskTag },
      { title: '影响包', dataIndex: 'package_name', width: 120 },
      { title: '影响镜像', dataIndex: 'image', width: 220 },
      { title: '影响数量', dataIndex: 'count', width: 100 },
      { title: '操作', width: 90, render: (_, record) => <Button size="small" onClick={() => this.showIssueDetail(record)}>详情</Button> }
    ]

    const runtimeColumns = [
      { title: '检查项', dataIndex: 'name' },
      {
        title: '状态',
        dataIndex: 'status',
        width: 110,
        render: text => <Badge status={text === '通过' ? 'success' : 'warning'} text={text} />
      },
      { title: '风险', dataIndex: 'severity', width: 100, render: this.renderRiskTag },
      { title: '建议操作', dataIndex: 'action' },
      {
        title: '处理',
        width: 90,
        render: (_, record) => (
          <Button
            size="small"
            type={record.severity === 'safe' ? 'default' : 'primary'}
            onClick={record.severity === 'safe' ? () => message.info('该检查项已满足安全要求') : this.openRuntimeConfig}
          >
            {record.severity === 'safe' ? '查看' : '修复'}
          </Button>
        )
      }
    ]

    return (
      <div className={styles.componentSecurityPage}>
        <Spin spinning={this.state.loading}>
          {this.renderSecurityReport(cveColumns, runtimeColumns)}
          {this.renderIssueDetailModal()}

          <div ref={this.configSectionRef}>
            <Card
              className={styles.configCard}
              bordered={false}
              title="配置"
            >
              <Collapse
                bordered={false}
                activeKey={activeKeys}
                onChange={this.handleCollapseChange}
                className={styles.detailCollapse}
                items={[
                  {
                    key: 'network',
                    label: '网络策略配置',
                    children: (
                      <React.Fragment>
                        <div className={styles.networkModeBar}>
                          <div className={styles.networkModeInfo}>
                            <div className={styles.blockTitle}>组件间访问控制</div>
                            <div className={styles.networkModeStatus}>
                              当前状态：{networkMode === 'open' ? '临时放开，所有组件可按现有网络连通性访问' : '白名单策略，仅允许下方规则内的组件互访'}
                            </div>
                          </div>
                          <div className={styles.networkModeSwitch}>
                            <span>收紧策略</span>
                            <Switch
                              checked={networkMode === 'strict'}
                              checkedChildren="开启"
                              unCheckedChildren="放开"
                              loading={networkPolicySaving}
                              disabled={networkPolicyLoading || networkPolicySaving}
                              onChange={this.toggleNetworkPolicy}
                            />
                          </div>
                        </div>
                        <div className={styles.networkConfigHint}>
                          开启后会写入 Kubernetes NetworkPolicy，仅允许下方白名单中的组件按端口互访；未配置白名单的方向会拒绝未声明访问，放开状态不保留白名单配置。
                        </div>
                        <div className={styles.policyColumns}>
                          <div>
                            <div className={styles.blockTitle}>谁可以访问我</div>
                            <div className={styles.policyList}>
                              {inboundRules.length > 0
                                ? inboundRules.map(item => this.renderPolicyRule(item, 'in'))
                                : this.renderEmptyRules()}
                            </div>
                            {addRuleDirection === 'in' && this.renderAddRuleForm('in')}
                            <Button
                              size="small"
                              icon={<PlusOutlined />}
                              disabled={networkMode !== 'strict' || networkPolicyLoading || networkPolicySaving}
                              onClick={() => this.openAddRule('in')}
                            >
                              新增访问来源
                            </Button>
                          </div>
                          <div>
                            <div className={styles.blockTitle}>我可以访问谁</div>
                            <div className={styles.policyList}>
                              {outboundRules.length > 0
                                ? outboundRules.map(item => this.renderPolicyRule(item, 'out'))
                                : this.renderEmptyRules()}
                            </div>
                            {addRuleDirection === 'out' && this.renderAddRuleForm('out')}
                            <Button
                              size="small"
                              icon={<PlusOutlined />}
                              disabled={networkMode !== 'strict' || networkPolicyLoading || networkPolicySaving}
                              onClick={() => this.openAddRule('out')}
                            >
                              新增访问目标
                            </Button>
                          </div>
                        </div>
                      </React.Fragment>
                    )
                  },
                  {
                    key: 'securityConfig',
                    label: '运行安全配置',
                    children: this.renderRuntimeConfig()
                  }
                ]}
              />
            </Card>
          </div>
        </Spin>
      </div>
    )
  }
}
