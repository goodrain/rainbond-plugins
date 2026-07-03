import React, { Component } from 'react'
import {
  Badge,
  Button,
  Card,
  Collapse,
  Form,
  Input,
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
import { fetchComponentReport } from '../../api'
import styles from './index.less'

const severityMeta = {
  critical: { label: '严重', color: 'red', weight: 4 },
  high: { label: '高危', color: 'volcano', weight: 3 },
  medium: { label: '中危', color: 'orange', weight: 2 },
  low: { label: '低危', color: 'blue', weight: 1 },
  safe: { label: '安全', color: 'green', weight: 0 }
}

const defaultInboundRules = [
  { key: 'gateway', source: 'ruoyi-gateway', port: '8080', origin: '组件依赖生成', removable: false },
  { key: 'admin-api', source: 'admin-api', port: '8080', origin: '组件依赖生成', removable: false },
  { key: 'ops-debug', source: 'ops-debug', port: '8080', origin: '手动新增', removable: true }
]

const defaultOutboundRules = [
  { key: 'mysql', target: 'mysql-8.0.18', port: '3306', origin: '组件依赖生成', removable: false },
  { key: 'redis', target: 'redis-6.2', port: '6379', origin: '组件依赖生成', removable: false },
  { key: 'nacos', target: 'nacos-2.2.2', port: '8848', origin: '手动新增', removable: true }
]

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
    report: null,
    activeKeys: ['network'],
    reportTab: 'image',
    networkMode: 'strict',
    inboundRules: defaultInboundRules,
    outboundRules: defaultOutboundRules,
    addRuleDirection: ''
  }

  componentDidMount() {
    this.loadReport()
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
    fetchComponentReport(this.props.baseInfo, this.getQuery())
      .then(report => this.setState({ report, loading: false }))
      .catch(() => {
        message.error('组件安全报告加载失败')
        this.setState({ loading: false })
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
    this.loadReport()
    message.success('安全检测任务已重新发起')
  }

  switchReportTab = reportTab => {
    this.setState({ reportTab })
  }

  showIssueDetail = () => {
    message.info('这里会展示漏洞影响范围、修复版本和修复建议')
  }

  toggleNetworkPolicy = checked => {
    const nextMode = checked ? 'strict' : 'open'
    this.setState({ networkMode: nextMode }, () => this.openSection('network'))
    if (nextMode === 'strict') {
      message.success('已恢复白名单网络策略')
      return
    }
    message.warning('已临时放开当前组件网络访问')
  }

  openAddRule = direction => {
    this.setState({ addRuleDirection: direction }, () => this.openSection('network'))
  }

  closeAddRule = () => {
    this.setState({ addRuleDirection: '' })
  }

  addPolicyRule = () => {
    const { addRuleDirection, inboundRules, outboundRules } = this.state
    const nextKey = `manual-${Date.now()}`
    if (addRuleDirection === 'in') {
      this.setState({
        inboundRules: inboundRules.concat({
          key: nextKey,
          source: 'new-service',
          port: '8080',
          origin: '手动新增',
          removable: true
        }),
        addRuleDirection: ''
      })
    } else {
      this.setState({
        outboundRules: outboundRules.concat({
          key: nextKey,
          target: 'new-target',
          port: '8080',
          origin: '手动新增',
          removable: true
        }),
        addRuleDirection: ''
      })
    }
    message.success('访问策略已新增')
  }

  deletePolicyRule = (direction, key) => {
    if (direction === 'in') {
      this.setState(prev => ({
        inboundRules: prev.inboundRules.filter(item => item.key !== key)
      }))
    } else {
      this.setState(prev => ({
        outboundRules: prev.outboundRules.filter(item => item.key !== key)
      }))
    }
    message.success('手动新增的访问策略已删除')
  }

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
        <strong>{direction === 'in' ? item.source : item.target}</strong>
        <span>{direction === 'in' ? '访问当前组件' : '当前组件访问'} · 端口 {item.port}</span>
      </div>
      <Tag color={item.removable ? 'blue' : 'green'}>{item.origin}</Tag>
      <Button
        size="small"
        disabled={!item.removable}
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

  renderAddRuleForm = direction => (
    <div className={styles.inlineAddRule}>
      <Form layout="inline">
        <Form.Item label={direction === 'in' ? '来源组件' : '目标组件'}>
          <Input defaultValue={direction === 'in' ? 'new-service' : 'new-target'} style={{ width: 160 }} />
        </Form.Item>
        <Form.Item label="端口">
          <Input defaultValue="8080" style={{ width: 90 }} />
        </Form.Item>
        <Form.Item>
          <Button size="small" onClick={this.closeAddRule}>取消</Button>
        </Form.Item>
        <Form.Item>
          <Button size="small" type="primary" onClick={this.addPolicyRule}>新增</Button>
        </Form.Item>
      </Form>
    </div>
  )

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
          <Button size="small" type="primary" icon={<ReloadOutlined />} onClick={this.rescanSecurityReport}>
            重新检测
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
      addRuleDirection
    } = this.state

    const cveColumns = [
      { title: 'CVE', dataIndex: 'cve', width: 170 },
      { title: '等级', dataIndex: 'severity', width: 100, render: this.renderRiskTag },
      { title: '影响包', dataIndex: 'package_name', width: 120 },
      { title: '影响镜像', dataIndex: 'image', width: 220 },
      { title: '影响数量', dataIndex: 'count', width: 100 },
      { title: '操作', width: 90, render: () => <Button size="small" onClick={this.showIssueDetail}>详情</Button> }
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
                              onChange={this.toggleNetworkPolicy}
                            />
                          </div>
                        </div>
                        <div className={styles.networkConfigHint}>
                          依赖关系自动生成的访问策略不可删除；手动新增的访问策略可以删除。
                        </div>
                        <div className={styles.policyColumns}>
                          <div>
                            <div className={styles.blockTitle}>谁可以访问我</div>
                            <div className={styles.policyList}>{inboundRules.map(item => this.renderPolicyRule(item, 'in'))}</div>
                            {addRuleDirection === 'in' && this.renderAddRuleForm('in')}
                            <Button size="small" icon={<PlusOutlined />} onClick={() => this.openAddRule('in')}>新增访问来源</Button>
                          </div>
                          <div>
                            <div className={styles.blockTitle}>我可以访问谁</div>
                            <div className={styles.policyList}>{outboundRules.map(item => this.renderPolicyRule(item, 'out'))}</div>
                            {addRuleDirection === 'out' && this.renderAddRuleForm('out')}
                            <Button size="small" icon={<PlusOutlined />} onClick={() => this.openAddRule('out')}>新增访问目标</Button>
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
