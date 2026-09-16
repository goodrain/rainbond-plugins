import React, { Component } from 'react'
import { Button, Select, Table, Tag, Space, Spin, Tooltip, message } from 'antd'
import {
  PlusOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  EyeOutlined,
} from '@ant-design/icons'
import S3StorageModal from '@/components/S3StorageModal'
import CreateRestoreModal from '@/components/CreateRestoreModal'
import { getRestoreList } from '@/api'
import styles from './index.less'

export default class RecoveryManagement extends Component {
  constructor(props) {
    super(props)
    this.state = {
      statusFilter: 'all',
      lastRefreshTime: this.getCurrentTime(),
      dataSource: [],
      loading: false,
      s3StorageVisible: false,
      createRestoreVisible: false,
    }
    this.pollingTimer = null
    this.pollingInterval = 5000 // 轮询间隔 5 秒
  }

  componentDidMount() {
    this.fetchRestoreList()
    // 检查是否有从备份管理传来的数据，自动打开弹窗
    const { restoreBackupData } = this.props
    if (restoreBackupData) {
      this.setState({ createRestoreVisible: true })
    }
  }

  componentDidUpdate(prevProps) {
    // 监听 restoreBackupData 变化，自动打开创建恢复任务弹窗
    const { restoreBackupData } = this.props
    if (restoreBackupData && restoreBackupData !== prevProps.restoreBackupData) {
      this.setState({ createRestoreVisible: true })
    }
  }

  componentWillUnmount() {
    this.stopPolling()
  }

  // 开始轮询
  startPolling = () => {
    if (this.pollingTimer) return
    this.pollingTimer = setInterval(() => {
      this.fetchRestoreList(true) // 静默刷新
    }, this.pollingInterval)
  }

  // 停止轮询
  stopPolling = () => {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer)
      this.pollingTimer = null
    }
  }

  // 检查是否需要轮询（有 running 状态的恢复任务）
  checkAndUpdatePolling = (dataSource) => {
    const hasRunning = dataSource.some(item => item.status === 'running')
    if (hasRunning) {
      this.startPolling()
    } else {
      this.stopPolling()
    }
  }

  getCurrentTime = () => {
    const now = new Date()
    return now.toLocaleTimeString('zh-CN', { hour12: false })
  }

  // 获取恢复任务列表
  fetchRestoreList = async (silent = false) => {
    const { statusFilter } = this.state
    if (!silent) {
      this.setState({ loading: true })
    }
    try {
      const params = {}
      if (statusFilter !== 'all') params.status = statusFilter

      const res = await getRestoreList(params)

      if (res.status === 200) {
        const dataSource = (res.data?.data || []).map(item => ({
          id: item.id,
          backupName: item.backup_name,
          restoreId: item.restore_id,
          backupId: item.backup_id,
          storageId: item.storage_id,
          status: item.status,
          targetRegion: item.target_region_id,
          eventId: item.event_id,
          errorMessage: item.error_message,
          startTime: this.formatTime(item.start_time),
          endTime: this.formatTime(item.end_time),
          duration: this.calculateDuration(item.start_time, item.end_time),
          createdAt: item.created_at,
          updatedAt: item.updated_at,
        }))
        this.setState({ dataSource, lastRefreshTime: this.getCurrentTime() })
        // 检查是否需要轮询
        this.checkAndUpdatePolling(dataSource)
      } else if (!silent) {
        message.error(res.message || '获取恢复列表失败')
      }
    } catch (error) {
      if (!silent) {
        message.error('获取恢复列表失败')
      }
      console.error(error)
    } finally {
      if (!silent) {
        this.setState({ loading: false })
      }
    }
  }

  // 格式化时间
  formatTime = (timeStr) => {
    if (!timeStr) return '-'
    const date = new Date(timeStr)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const hour = String(date.getHours()).padStart(2, '0')
    const minute = String(date.getMinutes()).padStart(2, '0')
    return `${month}/${day} ${hour}:${minute}`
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

  // 计算耗时（从开始时间和结束时间）
  calculateDuration = (startTime, endTime) => {
    if (!startTime || !endTime) return '-'
    const start = new Date(startTime)
    const end = new Date(endTime)
    const seconds = Math.floor((end - start) / 1000)
    return this.formatDuration(seconds)
  }

  handleRefresh = () => {
    this.fetchRestoreList()
  }

  // 处理筛选变化
  handleFilterChange = (key, value) => {
    this.setState({ [key]: value }, () => {
      this.fetchRestoreList()
    })
  }

  // 打开S3存储管理弹窗
  handleOpenS3Storage = () => {
    this.setState({ s3StorageVisible: true })
  }

  // 关闭S3存储管理弹窗
  handleCloseS3Storage = () => {
    this.setState({ s3StorageVisible: false })
  }

  // 打开创建恢复任务弹窗
  handleOpenCreateRestore = () => {
    this.setState({ createRestoreVisible: true })
  }

  // 关闭创建恢复任务弹窗
  handleCloseCreateRestore = () => {
    this.setState({ createRestoreVisible: false })
    // 清除从备份管理传来的数据
    const { onClearRestoreBackupData } = this.props
    onClearRestoreBackupData && onClearRestoreBackupData()
  }

  // 创建恢复任务成功后刷新列表
  handleCreateRestore = () => {
    this.handleCloseCreateRestore()
    this.fetchRestoreList()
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
        return '-'
    }
  }

  render() {
    const { onViewDetail } = this.props
    const { statusFilter, lastRefreshTime, dataSource, loading, s3StorageVisible, createRestoreVisible } = this.state

    const columns = [
      {
        title: '恢复源',
        dataIndex: 'backupName',
        key: 'backupName',
        render: (text) => {
            return <Tag color={text ? "blue": 'warning'}>{text || '文件上传'}</Tag>
        },
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        render: (status, record) => {
          const statusTag = this.renderStatus(status)
          if (status === 'failed' && record.errorMessage) {
            return (
              <Tooltip title={record.errorMessage}>
                {statusTag}
              </Tooltip>
            )
          }
          return statusTag
        },
      },
      {
        title: '开始时间',
        dataIndex: 'startTime',
        key: 'startTime',
      },
      {
        title: '结束时间',
        dataIndex: 'endTime',
        key: 'endTime',
      },
      {
        title: '耗时',
        dataIndex: 'duration',
        key: 'duration',
      },
      {
        title: '操作',
        key: 'action',
        render: (_, record) => (
          <EyeOutlined
            className={styles.actionIcon}
            onClick={() => onViewDetail && onViewDetail(record)}
          />
        ),
      },
    ]

    return (
      <div className={styles.container}>
        {/* 顶部操作栏 */}
        <div className={styles.toolbar}>
          <Space size="middle">
            <span>状态:</span>
            <Select
              value={statusFilter}
              onChange={(value) => this.handleFilterChange('statusFilter', value)}
              style={{ width: 120 }}
              options={[
                { value: 'all', label: '全部' },
                { value: 'completed', label: '完成' },
                { value: 'running', label: '恢复中' },
                { value: 'failed', label: '失败' },
              ]}
            />
            <div className={styles.refreshInfo}>
              <span>最后刷新: {lastRefreshTime}</span>
              <ReloadOutlined className={styles.refreshIcon} onClick={this.handleRefresh} />
            </div>
          </Space>
          <Space>
            <Button type="primary" icon={<PlusOutlined />} onClick={this.handleOpenCreateRestore}>
              创建恢复任务
            </Button>
            <Button icon={<CloudServerOutlined />} onClick={this.handleOpenS3Storage}>管理S3存储</Button>
          </Space>
        </div>

        {/* 恢复任务列表 */}
        <div className={styles.listSection}>
          <Spin spinning={loading}>
            <Table
              columns={columns}
              dataSource={dataSource}
              rowKey="id"
              pagination={false}
              onRow={(record) => ({
                onClick: () => onViewDetail && onViewDetail(record),
                style: { cursor: 'pointer' },
              })}
            />
          </Spin>
        </div>

        {/* S3存储管理弹窗 */}
        <S3StorageModal
          open={s3StorageVisible}
          onCancel={this.handleCloseS3Storage}
        />

        {/* 创建恢复任务弹窗 */}
        <CreateRestoreModal
          open={createRestoreVisible}
          onCancel={this.handleCloseCreateRestore}
          onOk={this.handleCreateRestore}
          initialBackupData={this.props.restoreBackupData}
        />
      </div>
    )
  }
}
