import React, { Component } from 'react'
import { Button, Table, Tag, Pagination, Spin, message, Empty, Tooltip } from 'antd'
import {
  CloseCircleFilled,
  CheckCircleFilled,
  BugOutlined,
  SafetyOutlined,
  CodeOutlined,
  CopyOutlined,
  FileTextOutlined,
  LoadingOutlined,
  ClockCircleOutlined,
} from '@ant-design/icons'
import {
  enableSourceScan,
  disableSourceScan,
  getSourceScanStatus,
  getSourceScanReport,
} from '../../api'
import { resolveComponentContext } from './componentContext'
import styles from './index.less'

export default class SourceScanPage extends Component {
  constructor(props) {
    super(props)
    const { componentId, componentName, region } = resolveComponentContext(props)
    this.state = {
      COMPONENT_ID: componentId,
      REGION: region,
      COMPONENT_NAME: componentName,
      // 页面加载状态
      pageLoading: true,
      // 开关操作中
      toggleLoading: false,
      // 问题列表加载中
      issuesLoading: false,
      // 是否已开启检测
      detectionEnabled: false,
      // 扫描状态: pending, checking, passed, failed
      scanStatus: 'pending',
      // 质量门条件列表
      qualityConditions: [],
      // 质量概览
      qualityOverview: {
        bugs: { value: '0', rating: 'A' },
        vulnerabilities: { value: '0', rating: 'A' },
        code_smells: { value: '0', rating: 'A' },
        duplication_rate: { value: '0%', rating: 'A' },
      },
      // 问题列表
      issues: [],
      // 分页信息
      currentPage: 1,
      pageSize: 20,
      totalIssues: 0,
      totalEffort: '0',
      // 状态更新时间
      updatedAt: '',
    }
  }

  componentDidMount() {
    this.fetchScanStatus()
  }

  // 获取扫描状态
  fetchScanStatus = async () => {
    const { REGION, COMPONENT_ID } = this.state
    try {
      this.setState({ pageLoading: true })
      const res = await getSourceScanStatus(REGION, COMPONENT_ID)
      const { data } = res.data || {}

      if (data) {
        this.setState({
          detectionEnabled: data.enabled || false,
          scanStatus: data.status || 'pending',
          qualityConditions: data.quality_conditions || [],
          updatedAt: data.updated_at || '',
        })

        // 只有检测完成（通过或未通过）时才获取报告
        const hasReport = data.enabled && (data.status === 'passed' || data.status === 'failed')
        if (hasReport) {
          this.fetchScanReport()
        }
      }
    } catch (error) {
      console.error('获取扫描状态失败:', error)
      message.error('获取扫描状态失败')
    } finally {
      this.setState({ pageLoading: false })
    }
  }

  // 获取扫描报告
  fetchScanReport = async (page = 1, pageSize = 20) => {
    const { REGION, COMPONENT_ID } = this.state
    try {
      this.setState({ issuesLoading: true })
      const res = await getSourceScanReport(REGION, COMPONENT_ID, { page, pageSize })
      const { data } = res.data || {}

      if (data) {
        const { quality_overview, issue_details } = data

        this.setState({
          qualityOverview: quality_overview || this.state.qualityOverview,
          issues: issue_details?.issues || [],
          totalIssues: issue_details?.total || 0,
          totalEffort: issue_details?.total_effort || '0',
          currentPage: issue_details?.page || 1,
          pageSize: issue_details?.page_size || 20,
        })
      }
    } catch (error) {
      console.error('获取扫描报告失败:', error)
      message.error('获取扫描报告失败')
    } finally {
      this.setState({ issuesLoading: false })
    }
  }

  // 切换检测开关
  handleToggleDetection = async (checked) => {
    const { REGION, COMPONENT_ID, COMPONENT_NAME } = this.state
    try {
      this.setState({ toggleLoading: true })

      if (checked) {
        // 开启检测
        await enableSourceScan(REGION, {
          component_id: COMPONENT_ID,
          component_name: COMPONENT_NAME,
        })
        message.success('已开启源码检测,重新构建后生效')
      } else {
        // 关闭检测
        await disableSourceScan(REGION, COMPONENT_ID)
        message.success('已关闭源码检测')
      }

      // 重新获取状态
      await this.fetchScanStatus()
    } catch (error) {
      console.error('切换检测状态失败:', error)
      message.error(checked ? '开启检测失败' : '关闭检测失败')
    } finally {
      this.setState({ toggleLoading: false })
    }
  }

  // 分页切换
  handlePageChange = (page, pageSize) => {
    this.setState({ currentPage: page, pageSize })
    this.fetchScanReport(page, pageSize)
  }

  // 严重程度配置
  severityConfig = {
    Blocker: { label: '阻断', desc: '必须立即修复 - 可能导致应用崩溃或数据丢失的严重问题', priority: '最高', color: '#f5222d' },
    Critical: { label: '严重', desc: '需要尽快修复 - 可能导致应用异常或安全漏洞', priority: '高', color: '#ff4d4f' },
    Major: { label: '主要', desc: '应该修复 - 影响应用质量，但不会立即造成问题', priority: '中', color: '#fa8c16' },
    Minor: { label: '次要', desc: '建议修复 - 轻微的代码质量问题', priority: '低', color: '#faad14' },
    Info: { label: '提示', desc: '可选修复 - 代码改进建议', priority: '最低', color: '#1890ff' },
  }

  // 严重程度说明
  getSeverityTooltip = (severity) => {
    const info = this.severityConfig[severity]
    if (!info) return severity

    return (
      <div className={styles.severityTooltip}>
        <div className={styles.severityTitle}>{info.label}（{severity}）</div>
        <div className={styles.severityDesc}>{info.desc}</div>
        <div className={styles.severityPriority}>优先级：{info.priority}</div>
      </div>
    )
  }

  // 渲染严重程度标签
  renderSeverityTag = (severity) => {
    const info = this.severityConfig[severity] || { label: severity, color: '#1890ff' }
    return (
      <Tooltip title={this.getSeverityTooltip(severity)} placement="top">
        <Tag color={info.color} style={{ borderRadius: 4, cursor: 'pointer' }}>
          {info.label}
        </Tag>
      </Tooltip>
    )
  }

  // 渲染状态图标和样式
  renderStatusCard = () => {
    const { scanStatus, updatedAt } = this.state

    const statusConfig = {
      pending: {
        icon: <ClockCircleOutlined className={styles.statusIconPending} />,
        cardClass: styles.statusCardPending,
        tagColor: '#faad14',
        tagText: '待检测',
        desc: '等待代码扫描，请重新构建组件后开始检测',
      },
      checking: {
        icon: <LoadingOutlined className={styles.statusIconChecking} />,
        cardClass: styles.statusCardChecking,
        tagColor: '#1890ff',
        tagText: '检测中',
        desc: '正在进行代码扫描，请耐心等待...',
      },
      passed: {
        icon: <CheckCircleFilled className={styles.statusIconSuccess} />,
        cardClass: styles.statusCardSuccess,
        tagColor: '#52c41a',
        tagText: '检测通过',
        desc: '代码质量符合要求',
      },
      failed: {
        icon: <CloseCircleFilled className={styles.statusIconError} />,
        cardClass: styles.statusCardError,
        tagColor: '#ff4d4f',
        tagText: '检测未通过',
        desc: '发现代码质量问题',
      },
    }

    const config = statusConfig[scanStatus] || statusConfig.pending

    return (
      <div className={`${styles.statusCard} ${config.cardClass}`}>
        <div className={styles.statusInfo}>
          {config.icon}
          <div className={styles.statusText}>
            <div className={styles.statusTitle}>当前状态</div>
            <div className={styles.statusDesc}>{config.desc}</div>
          </div>
        </div>
        <div className={styles.statusRight}>
          <Tag color={config.tagColor} className={styles.statusTag}>
            {config.tagText}
          </Tag>
          {updatedAt && (
            <div className={styles.updateTime}>更新时间：{updatedAt}</div>
          )}
        </div>
      </div>
    )
  }

  // 渲染质量门条件表格
  renderQualityConditionsTable = () => {
    const { qualityConditions, scanStatus } = this.state

    // 只有失败状态才显示
    if (scanStatus !== 'failed' || qualityConditions.length === 0) {
      return null
    }

    // 筛选未通过的条件
    const failedConditions = qualityConditions.filter(
      (item) => item.status === '未通过'
    )

    if (failedConditions.length === 0) {
      return null
    }

    const columns = [
      {
        title: '质量指标',
        dataIndex: 'quality_metric',
        key: 'quality_metric',
      },
      {
        title: '范围',
        dataIndex: 'condition_type',
        key: 'condition_type',
      },
      {
        title: '条件',
        dataIndex: 'condition',
        key: 'condition',
      },
      {
        title: '实际值',
        dataIndex: 'actual_value',
        key: 'actual_value',
        render: (text) => (
          <span style={{ color: '#ff4d4f', fontWeight: 500 }}>{text}</span>
        ),
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        render: (text) => (
          <Tag
            color={text === '未通过' ? '#ff4d4f' : '#52c41a'}
            style={{ borderRadius: 4 }}
          >
            {text}
          </Tag>
        ),
      },
    ]

    const dataSource = failedConditions.map((item, index) => ({
      ...item,
      key: index,
    }))

    return (
      <div className={styles.failedReasons}>
        <Table
          columns={columns}
          dataSource={dataSource}
          pagination={false}
          className={styles.metricsTable}
          rowClassName={styles.tableRow}
        />
        <div className={styles.suggestion}>
          建议：请查看下方详细报告，优先处理标记为 阻碍 和 严重 的问题。
        </div>
      </div>
    )
  }

  // 质量指标说明配置
  metricConfig = {
    bugs: {
      icon: <BugOutlined />,
      label: '缺陷',
      desc: '代码中的功能缺陷，会导致程序运行不正常',
    },
    vulnerabilities: {
      icon: <SafetyOutlined />,
      label: '漏洞',
      desc: '代码中存在的安全缺陷，可能被恶意利用',
    },
    code_smells: {
      icon: <CodeOutlined />,
      label: '不规范',
      desc: '代码设计不佳，难以维护或扩展',
    },
    duplication_rate: {
      icon: <CopyOutlined />,
      label: '重复率',
      desc: '代码中重复代码块的占比',
    },
  }

  // 问题类型配置
  issueTypeConfig = {
    'Bug': { label: '缺陷', icon: <BugOutlined /> },
    'Code Smell': { label: '不规范', icon: <CodeOutlined /> },
    'Vulnerability': { label: '漏洞', icon: <SafetyOutlined /> },
    'Security Hotspot': { label: '安全热点', icon: <SafetyOutlined /> },
  }

  // 渲染问题类型
  renderIssueType = (type) => {
    const config = this.issueTypeConfig[type] || { label: type, icon: <CodeOutlined /> }
    return (
      <span className={styles.issueType}>
        {config.icon} {config.label}
      </span>
    )
  }

  // 渲染质量概览卡片
  renderQualityOverviewCards = () => {
    const { qualityOverview } = this.state

    const overviewItems = [
      {
        key: 'bugs',
        value: qualityOverview.bugs?.value || '0',
      },
      {
        key: 'vulnerabilities',
        value: qualityOverview.vulnerabilities?.value || '0',
      },
      {
        key: 'code_smells',
        value: qualityOverview.code_smells?.value || '0',
      },
      {
        key: 'duplication_rate',
        value: qualityOverview.duplication_rate?.value || '0%',
      },
    ]

    return (
      <div className={styles.overviewCards}>
        {overviewItems.map((item) => {
          const config = this.metricConfig[item.key]
          return (
            <div key={item.key} className={styles.overviewCard}>
              <div className={styles.cardIcon}>{config.icon}</div>
              <div className={styles.cardValue}>{item.value}</div>
              <div className={styles.cardLabel}>{config.label}</div>
              <div className={styles.cardDesc}>{config.desc}</div>
            </div>
          )
        })}
      </div>
    )
  }

  render() {
    const {
      pageLoading,
      toggleLoading,
      issuesLoading,
      detectionEnabled,
      issues,
      currentPage,
      pageSize,
      totalIssues,
      totalEffort,
    } = this.state

    const startIndex = (currentPage - 1) * pageSize + 1
    const endIndex = Math.min(currentPage * pageSize, totalIssues)

    // 只有检测完成（通过或未通过）时才显示报告
    const { scanStatus } = this.state
    const hasReport = detectionEnabled && (scanStatus === 'passed' || scanStatus === 'failed')

    if (pageLoading) {
      return (
        <div className={styles.loadingContainer}>
          <Spin size="large" tip="加载中..." />
        </div>
      )
    }

    return (
      <div className={styles.container}>
        {/* Source Code Detection Section */}
        <div className={styles.section}>
          <div className={styles.sectionHeader}>
            <div className={styles.sectionTitle}>
              <span>源码检测</span>
            </div>
            <div className={styles.toggleWrapper}>
              {detectionEnabled ? (
                <Button
                  danger
                  onClick={() => this.handleToggleDetection(false)}
                  loading={toggleLoading}
                >
                  关闭检测
                </Button>
              ) : (
                <Button
                  type="primary"
                  onClick={() => this.handleToggleDetection(true)}
                  loading={toggleLoading}
                >
                  开启检测
                </Button>
              )}
            </div>
          </div>

          {detectionEnabled ? (
            <>
              {/* Status Card */}
              {this.renderStatusCard()}

              {/* Failed Reasons Table */}
              {this.renderQualityConditionsTable()}
            </>
          ) : (
            <div className={styles.emptyState}>
              <Empty description="检测未开启，请打开开关启用源码检测" />
            </div>
          )}
        </div>

        {/* Code Quality Metrics and Detection Report */}
        {hasReport && (
          <div className={styles.section}>
            <div className={styles.reportTitle}>检测报告</div>

            {/* Quality Overview */}
            <div className={styles.qualityOverview}>
              <div className={styles.overviewTitle}>质量概览</div>
              {this.renderQualityOverviewCards()}
            </div>

            {/* Issues Detail */}
            <div className={styles.issuesSection}>
              <div className={styles.issuesHeader}>
                <span className={styles.issuesTitle}>问题详情</span>
                <span className={styles.issuesSummary}>
                  {totalIssues.toLocaleString()} issues &nbsp;&nbsp; {totalEffort}
                </span>
              </div>

              <Spin spinning={issuesLoading}>
                <div className={styles.issuesList}>
                  {issues.length > 0 ? (
                    issues.map((issue) => (
                      <div key={issue.id} className={styles.issueItem}>
                        <div className={styles.issueFile}>
                          <FileTextOutlined className={styles.fileIcon} />
                          <span>{issue.file}</span>
                        </div>
                        <div className={styles.issueContent}>
                          <div className={styles.issueMain}>
                            <div className={styles.issueTitle}>
                              {issue.description}
                            </div>
                            <div className={styles.issueMeta}>
                              {this.renderIssueType(issue.type)}
                              {this.renderSeverityTag(issue.severity)}
                            </div>
                          </div>
                          <div className={styles.issueDate}>
                            问题所在行数： &nbsp; {issue.line}
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <Empty description="暂无问题" />
                  )}
                </div>
              </Spin>

              {totalIssues > 0 && (
                <div className={styles.issuesPagination}>
                  <span className={styles.paginationInfo}>
                    显示 {startIndex}-{endIndex} / {totalIssues.toLocaleString()}{' '}
                    个问题
                  </span>
                  <Pagination
                    current={currentPage}
                    pageSize={pageSize}
                    total={totalIssues}
                    onChange={this.handlePageChange}
                    showSizeChanger
                    showQuickJumper
                    pageSizeOptions={['10', '20', '50', '100']}
                    size="small"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }
}
