import React, { Component } from 'react'
import { Tag, Card, Row, Col, Space, Spin, message } from 'antd'
import {
  ArrowLeftOutlined,
  CloudUploadOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  CloseCircleOutlined,
  TeamOutlined,
  AppstoreOutlined,
  BlockOutlined,
  HddOutlined,
  UserOutlined
} from '@ant-design/icons'
import { getBackupDetail, getBackupLogs, getStorageList } from '@/api'
import styles from './index.less'

export default class BackupDetail extends Component {
  constructor(props) {
    super(props)
    this.state = {
      loading: false,
      detailData: null,
      logs: [],
      storageMap: {}, // storage_id -> storage_name 映射
    }
    this.pollingTimer = null
    this.pollingInterval = 3000 // 轮询间隔 3 秒
  }

  componentDidMount() {
    this.fetchStorageList()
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

  // 获取存储列表用于显示存储名称
  fetchStorageList = async () => {
    try {
      const res = await getStorageList()
      if (res.status === 200) {
        const storageMap = {}
          ; (res.data.data || []).forEach(item => {
            storageMap[item.storage_id] = item.storage_name
          })
        this.setState({ storageMap })
      }
    } catch (error) {
      console.error('获取存储列表失败:', error)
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
        getBackupDetail(detailData.id),
        getBackupLogs(detailData.id),
      ])

      if (detailRes.status === 200) {
        const transformedData = this.transformDetailData(detailRes.data.data)
        this.setState({ detailData: transformedData })
        // 检查是否需要轮询
        this.checkAndUpdatePolling(transformedData?.status)
      } else if (!silent) {
        message.error(detailRes.data?.message || '获取备份详情失败')
      }

      if (logsRes.status === 200) {
        this.setState({
          logs: this.transformLogs(logsRes.data.data || []),
        })
      }
    } catch (error) {
      if (!silent) {
        message.error('获取备份详情失败')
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
      backupId: data.backup_id,
      name: data.backup_name,
      type: data.backup_type,
      status: data.status,
      size: data.backup_size ? this.formatFileSize(data.backup_size) : '-',
      createdTime: this.formatTime(data.start_time),
      completedTime: this.formatTime(data.end_time),
      storageId: data.storage_id,
      storagePath: data.s3_path || '-',
      errorMessage: data.error_message,
      stats: {
        teams: data.tenant_count || 0,
        apps: data.app_count || 0,
        components: data.component_count || 0,
        volumes: data.pvc_count || 0,
        users: data.user_count || 0,
      },
    }
  }

  // 转换日志数据
  transformLogs = (logs) => {
    return logs.map(log => ({
      time: this.formatLogTime(log.timestamp),
      level: (log.level || 'info').toUpperCase(),
      step: log.step,
      message: log.message,
    }))
  }

  // 格式化文件大小
  formatFileSize = (bytes) => {
    if (!bytes || bytes === 0) return '-'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    let unitIndex = 0
    let size = bytes
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024
      unitIndex++
    }
    return `${size.toFixed(1)} ${units[unitIndex]}`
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
            备份中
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

  // 渲染类型标签
  renderTypeTag = (type) => {
    if (type === 'manual') {
      return <Tag color="blue">手动备份</Tag>
    }
    return <Tag color="green">自动备份</Tag>
  }

  render() {
    const { onBack, detailData: propsData } = this.props
    const { loading, detailData: stateData, logs, storageMap } = this.state

    // 默认数据
    const defaultData = {
      id: propsData?.id || '-',
      name: propsData?.name || '备份详情',
      type: propsData?.type || 'manual',
      status: propsData?.status || 'completed',
      size: '-',
      createdTime: '-',
      completedTime: '-',
      storageId: propsData?.storageId || null,
      storagePath: '-',
      stats: {
        teams: 0,
        apps: 0,
        components: 0,
        volumes: 0,
      },
    }

    // 合并数据
    const data = stateData || defaultData

    return (
      <Spin spinning={loading}>
        <div className={styles.container}>
          {/* 顶部标题栏 */}
          <div className={styles.header}>
            <Space size="middle">
              <ArrowLeftOutlined className={styles.backIcon} onClick={onBack} />
              <CloudUploadOutlined className={styles.titleIcon} />
              <span className={styles.title}>{data.name}</span>
            </Space>
          </div>

          {/* 基本信息 */}
          <Card className={styles.card}>
            <div className={styles.sectionTitle}>基本信息</div>
            <Row gutter={[24, 16]}>
              <Col span={6}>
                <div className={styles.infoLabel}>备份 ID</div>
                <div className={styles.infoValue}>{data.id}</div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>备份类型</div>
                <div className={styles.infoValue}>{this.renderTypeTag(data.type)}</div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>状态</div>
                <div className={styles.infoValue}>{this.renderStatus(data.status)}</div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>备份大小</div>
                <div className={styles.infoValue}>{data.size}</div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>创建时间</div>
                <div className={styles.infoValue}>{data.createdTime}</div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>完成时间</div>
                <div className={styles.infoValue}>{data.completedTime}</div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>存储源</div>
                <div className={styles.infoValue}>
                  <Tag>{storageMap[data.storageId] || data.storageId || '-'}</Tag>
                </div>
              </Col>
              <Col span={6}>
                <div className={styles.infoLabel}>存储路径</div>
                <div className={styles.infoValue}>{data.storagePath}</div>
              </Col>
            </Row>
          </Card>




          {/* 备份数据统计 */}
          <Card className={styles.card}>
            <div className={styles.sectionTitle}>备份数据统计</div>
            <Row justify="space-around">
              <Col span={4}>
                <div className={styles.statCard}>
                  <div className={styles.statIcon} style={{ backgroundColor: '#e6f7ff' }}>
                    <TeamOutlined style={{ color: '#1890ff' }} />
                  </div>
                  <div className={styles.statInfo}>
                    <div className={styles.statNumber}>{data.stats.teams}</div>
                    <div className={styles.statLabel}>团队</div>
                  </div>
                </div>
              </Col>
              <Col span={4}>
                <div className={styles.statCard}>
                  <div className={styles.statIcon} style={{ backgroundColor: '#e6f7ff' }}>
                    <UserOutlined style={{ color: '#1890ff' }} />
                  </div>
                  <div className={styles.statInfo}>
                    <div className={styles.statNumber}>{data.stats.users}</div>
                    <div className={styles.statLabel}>用户</div>
                  </div>
                </div>
              </Col>
              <Col span={4}>
                <div className={styles.statCard}>
                  <div className={styles.statIcon} style={{ backgroundColor: '#f0f5ff' }}>
                    <AppstoreOutlined style={{ color: '#2f54eb' }} />
                  </div>
                  <div className={styles.statInfo}>
                    <div className={styles.statNumber}>{data.stats.apps}</div>
                    <div className={styles.statLabel}>应用</div>
                  </div>
                </div>
              </Col>
              <Col span={4}>
                <div className={styles.statCard}>
                  <div className={styles.statIcon} style={{ backgroundColor: '#e6fffb' }}>
                    <BlockOutlined style={{ color: '#13c2c2' }} />
                  </div>
                  <div className={styles.statInfo}>
                    <div className={styles.statNumber}>{data.stats.components}</div>
                    <div className={styles.statLabel}>组件</div>
                  </div>
                </div>
              </Col>
              <Col span={4}>
                <div className={styles.statCard}>
                  <div className={styles.statIcon} style={{ backgroundColor: '#fff7e6' }}>
                    <HddOutlined style={{ color: '#fa8c16' }} />
                  </div>
                  <div className={styles.statInfo}>
                    <div className={styles.statNumber}>{data.stats.volumes}</div>
                    <div className={styles.statLabel}>存储卷</div>
                  </div>
                </div>
              </Col>
            </Row>
          </Card>

          {/* 执行日志 */}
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
      </Spin>
    )
  }
}
