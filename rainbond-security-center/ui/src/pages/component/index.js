import React, { Component } from 'react'
import { Button, Spin, Table, Tag, message } from 'antd'
import { ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { fetchComponentReport } from '../../api'
import styles from './index.less'

const severityMeta = {
  critical: { label: '严重', className: styles.critical },
  high: { label: '高危', className: styles.high },
  medium: { label: '中危', className: styles.medium },
  low: { label: '低危', className: styles.low }
}

export default class ComponentSecurityReport extends Component {
  state = {
    loading: true,
    report: null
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

  renderSummary() {
    const { report } = this.state
    if (!report) return null
    const summaryItems = [
      ['严重', report.summary.critical, styles.critical],
      ['高危', report.summary.high, styles.high],
      ['中危', report.summary.medium, styles.medium],
      ['低危', report.summary.low, styles.low]
    ]
    return (
      <section className={styles.summary}>
        <div className={styles.componentTitle}>
          <SafetyCertificateOutlined />
          <div>
            <h2>{report.component || report.service_alias || '当前组件'}</h2>
            <p>{report.team_name} / {report.region_name}</p>
          </div>
        </div>
        <div className={styles.totalBox}>
          <strong>{report.summary.total}</strong>
          <span>问题总数</span>
        </div>
        <div className={styles.severityGrid}>
          {summaryItems.map(([label, value, className]) => (
            <div className={className} key={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>
        <div className={styles.scanInfo}>
          <Tag color="success">{report.scan_trust.status}</Tag>
          <span>最近扫描：{report.scan_trust.last_finished_at}</span>
          <span>扫描耗时：{report.scan_trust.duration}</span>
        </div>
      </section>
    )
  }

  renderIssues() {
    const { report } = this.state
    const columns = [
      {
        title: '问题',
        dataIndex: 'cve',
        render: (value, row) => (
          <div>
            <strong>{value}</strong>
            <p>{row.package_name} / {row.image}</p>
          </div>
        )
      },
      {
        title: '等级',
        dataIndex: 'severity',
        width: 100,
        render: value => <Tag className={severityMeta[value]?.className}>{severityMeta[value]?.label || value}</Tag>
      },
      { title: '影响数量', dataIndex: 'count', width: 110 },
      { title: '组件', dataIndex: 'component', width: 160 },
      { title: '建议', dataIndex: 'suggestion', width: 300 }
    ]
    return (
      <section className={styles.issueSection}>
        <div className={styles.sectionHeader}>
          <h2>组件安全问题</h2>
          <Button icon={<ReloadOutlined />} onClick={this.loadReport}>
            重新加载
          </Button>
        </div>
        <Table
          rowKey="id"
          columns={columns}
          dataSource={report ? report.issues : []}
          pagination={false}
        />
      </section>
    )
  }

  render() {
    return (
      <div className={styles.componentReport}>
        <Spin spinning={this.state.loading}>
          {this.renderSummary()}
          {this.renderIssues()}
        </Spin>
      </div>
    )
  }
}
