import React, { Component } from 'react'
import { Tag, Card, Row, Col, Space, Spin, message } from 'antd'
import {
  ArrowLeftOutlined,
  CloudDownloadOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  CloseCircleOutlined,
} from '@ant-design/icons'
import { getRestoreDetail, getRestoreLogs } from '@/api'
import styles from './index.less'

export default class RecoveryDetail extends Component {
  constructor(props) {
    super(props)
    this.state = {
      loading: false,
      detailData: null,
      logs: [],
    }
    this.pollingTimer = null
    this.pollingInterval = 3000 // 轮询间隔 3 秒
  }

  componentDidMount() {
    this.fetchData()
  }

  componentDidUpdate(prevProps) {
    const { detailData } = this.props
    if (detailData?.id !== prevProps.detailData?.id) {
      this.stopPolling()
      this.fetchData()
    }
  }

  componentWillUnmount() {
    this.stopPolling()
  }

  // 开始轮询
  startPolling = () => {
    if (this.pollingTimer) return
    this.pollingTimer = setInterval(() => {
      this.fetchData(true) // 静默刷新
    }, this.pollingInterval)
  }

  // 停止轮询
  stopPolling = () => {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer)
      this.pollingTimer = null
    }
  }

  // 检查是否需要轮询
  checkAndUpdatePolling = (status) => {
    if (status === 'running') {
      this.startPolling()
    } else {
      this.stopPolling()
    }
  }

  fetchData = async (silent = false) => {
    const { detailData } = this.props
    if (!detailData?.id) return

    if (!silent) {
      this.setState({ loading: true })
    }
    try {
      // 并行获取详情和日志
      const [detailRes, logsRes] = await Promise.all([
        getRestoreDetail(detailData.id),
        getRestoreLogs(detailData.id),
      ])

      if (detailRes.status === 200) {
        const transformedData = this.transformDetailData(detailRes.data?.data || detailRes.data)
        this.setState({ detailData: transformedData })
        // 检查是否需要轮询
        this.checkAndUpdatePolling(transformedData?.status)
      } else if (!silent) {
        message.error(detailRes.data?.message || '获取恢复详情失败')
      }

      if (logsRes.status === 200) {
        this.setState({
          logs: this.transformLogs(logsRes.data?.data || logsRes.data || []),
        })
      }
    } catch (error) {
      if (!silent) {
        message.error('获取恢复详情失败')
      }
      console.error(error)
    } finally {
      if (!silent) {
        this.setState({ loading: false })
      }
    }
  }

  // 转换详情数据
  transformDetailData = (data) => {
    if (!data) return null
    return {
      id: data.id,
      restoreId: data.restore_id,
      backupId: data.backup_id,
      status: data.status,
      targetRegionId: data.target_region_id,
      eventId: data.event_id,
      errorMessage: data.error_message,
      duration: this.calculateDuration(data.start_time, data.end_time),
      startTime: this.formatTime(data.start_time),
      endTime: this.formatTime(data.end_time),
    }
  }

  // 计算耗时
  calculateDuration = (startTime, endTime) => {
    if (!startTime || !endTime) return '-'
    const start = new Date(startTime)
    const end = new Date(endTime)
    const seconds = Math.floor((end - start) / 1000)
    return this.formatDuration(seconds)
  }

  // 转换日志数据
  transformLogs = (logs) => {
    return logs.map(log => ({
      time: this.formatLogTime(log.timestamp || log.time),
      level: log.level || 'INFO',
      message: log.message,
    }))
  }

  // 格式化时间
  formatTime = (timeStr) => {
    if (!timeStr) return '-'
    const date = new Date(timeStr)
    return date.toLocaleString('zh-CN')
  }

  // 格式化日志时间
  formatLogTime = (timeStr) => {
    if (!timeStr) return '-'
    const date = new Date(timeStr)
    return date.toLocaleTimeString('zh-CN', { hour12: false })
  }

  // 格式化耗时
  formatDuration = (seconds) => {
    if (!seconds || seconds === 0) return '-'
    if (seconds < 60) return `${seconds}秒`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟`
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return `${hours}小时${minutes}分钟`
  }

  // 渲染状态
  renderStatus = (status) => {
    switch (status) {
      case 'completed':
        return (
          <Tag color="success" icon={<CheckCircleOutlined />}>
            完成
          </Tag>
        )
      case 'running':
        return (
          <Tag color="processing" icon={<SyncOutlined spin />}>
            恢复中
          </Tag>
        )
      case 'failed':
        return (
          <Tag color="error" icon={<CloseCircleOutlined />}>
            失败
          </Tag>
        )
      default:
        return null
    }
  }

  render() {
    const { onBack, detailData: propsData } = this.props
    const { loading, detailData: stateData, logs } = this.state

    // 默认数据
    const defaultData = {
      id: propsData?.id || '-',
      restoreId: propsData?.restoreId || '-',
      backupId: propsData?.backupId || '-',
      status: propsData?.status || 'running',
      targetRegionId: propsData?.targetRegion || '-',
      errorMessage: propsData?.errorMessage || '',
      duration: propsData?.duration || '-',
      startTime: propsData?.startTime || '-',
      endTime: propsData?.endTime || '-',
    }

    const data = stateData || defaultData

    return (
      <Spin spinning={loading}>
        <div className={styles.container}>
          {/* 顶部标题栏 */}
          <div className={styles.header}>
            <Space size="middle">
              <ArrowLeftOutlined className={styles.backIcon} onClick={onBack} />
              <CloudDownloadOutlined className={styles.titleIcon} />
              <span className={styles.title}>恢复任务</span>
            </Space>
          </div>

          {/* 基本信息 */}
          <Card className={styles.card}>
            <div className={styles.sectionTitle}>基本信息</div>
            <Row gutter={[24, 16]}>
              <Col span={8}>
                <div className={styles.infoLabel}>恢复任务 ID</div>
                <div className={styles.infoValue}>{data.restoreId}</div>
              </Col>
              <Col span={8}>
                <div className={styles.infoLabel}>备份 ID</div>
                <div className={styles.infoValue}>{data.backupId}</div>
              </Col>
              <Col span={8}>
                <div className={styles.infoLabel}>状态</div>
                <div className={styles.infoValue}>{this.renderStatus(data.status)}</div>
              </Col>
              <Col span={8}>
                <div className={styles.infoLabel}>耗时</div>
                <div className={styles.infoValue}>{data.duration}</div>
              </Col>
              <Col span={8}>
                <div className={styles.infoLabel}>开始时间</div>
                <div className={styles.infoValue}>{data.startTime}</div>
              </Col>
              <Col span={8}>
                <div className={styles.infoLabel}>结束时间</div>
                <div className={styles.infoValue}>{data.endTime}</div>
              </Col>
              {data.errorMessage && (
                <Col span={16}>
                  <div className={styles.infoLabel}>错误信息</div>
                  <div className={styles.infoValue} style={{ color: '#ff4d4f' }}>{data.errorMessage}</div>
                </Col>
              )}
            </Row>
          </Card>

          {/* 执行日志 */}
          <div style={{padding: '24px 0 0 '}}>
            <Card className={styles.card}>
              <div className={styles.sectionTitle}>
                执行日志
                <span className={styles.logCount}>共 {logs.length} 条</span>
              </div>
              <div className={styles.logContent}>
                {logs.length > 0 ? (
                  logs.map((log, index) => (
                    <div key={index} className={styles.logLine}>
                      <span className={styles.logTime}>[{log.time}]</span>
                      <span className={`${styles.logLevel} ${styles[`log${log.level}`]}`}>[{log.level}]</span>
                      <span className={styles.logMessage}>{log.message}</span>
                    </div>
                  ))
                ) : (
                  <div className={styles.emptyLogs}>暂无日志</div>
                )}
              </div>
            </Card>
          </div>

        </div>
      </Spin>
    )
  }
}
