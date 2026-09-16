import React, { Component } from 'react'
import { Button, Select, Table, Tag, Space, Dropdown, Spin, message } from 'antd'
import {
  PlusOutlined,
  CalendarOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  SyncOutlined,
  CloseCircleOutlined,
  CloudServerOutlined,
  EllipsisOutlined,
  EyeOutlined,
  DownloadOutlined,
  UndoOutlined,
  DeleteOutlined,
} from '@ant-design/icons'
import ManualBackupModal from '@/components/ManualBackupModal'
import S3StorageModal from '@/components/S3StorageModal'
import AutoBackupModal from '@/components/AutoBackupModal'
import {
  getBackupList,
  deleteBackup,
  getBackupDownloadUrl,
  getStorageList,
} from '@/api'
import styles from './index.less'

export default class BackupManagement extends Component {
  constructor(props) {
    super(props)
    this.state = {
      storageFilter: 'all',
      statusFilter: 'all',
      typeFilter: 'all',
      lastRefreshTime: this.getCurrentTime(),
      dataSource: [],
      storageOptions: [],
      loading: false,
      manualBackupVisible: false,
      s3StorageVisible: false,
      autoBackupVisible: false,
    }
    this.pollingTimer = null
    this.pollingInterval = 5000 // 轮询间隔 5 秒
  }

  componentDidMount() {
    this.fetchBackupList()
    this.fetchStorageList()
  }

  componentWillUnmount() {
    this.stopPolling()
  }

  // 开始轮询
  startPolling = () => {
    if (this.pollingTimer) return // 已经在轮询中
    this.pollingTimer = setInterval(() => {
      this.fetchBackupList(true) // 静默刷新，不显示 loading
    }, this.pollingInterval)
  }

  // 停止轮询
  stopPolling = () => {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer)
      this.pollingTimer = null
    }
  }

  // 检查是否需要轮询（有 running 状态的备份）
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

  // 获取备份列表
  fetchBackupList = async (silent = false) => {
    const { storageFilter, statusFilter, typeFilter } = this.state
    if (!silent) {
      this.setState({ loading: true })
    }
    try {
      const params = {}
      if (statusFilter !== 'all') params.status = statusFilter
      if (typeFilter !== 'all') params.backup_type = typeFilter
      if (storageFilter !== 'all') params.storage_id = storageFilter

      const res = await getBackupList(params)
      if (res.status === 200) {
        const dataSource = (res.data.data || []).map(item => ({
          id: item.id,
          backupId: item.backup_id,
          name: item.backup_name,
          type: item.backup_type,
          storageId: item.storage_id,
          status: item.status,
          size: item.backup_size ? this.formatFileSize(item.backup_size) : '-',
          createdTime: this.formatTime(item.created_at),
          errorMessage: item.error_message,
        }))
        this.setState({ dataSource, lastRefreshTime: this.getCurrentTime() })
        // 检查是否需要轮询
        this.checkAndUpdatePolling(dataSource)
      } else {
        message.error(res.data?.message || '获取备份列表失败')
      }
    } catch (error) {
      message.error('获取备份列表失败')
      console.error(error)
    } finally {
      if (!silent) {
        this.setState({ loading: false })
      }
    }
  }

  // 获取存储列表（用于筛选和显示存储名称）
  fetchStorageList = async () => {
    try {
      const res = await getStorageList()
      if (res.status === 200) {
        const storageOptions = [
          { value: 'all', label: '全部' },
          ...(res.data.data || []).map(item => ({
            value: item.storage_id,  // 使用 storage_id 匹配备份列表中的 storageId
            label: item.storage_name,
          })),
        ]
        this.setState({ storageOptions })
      }
    } catch (error) {
      console.error('获取存储列表失败:', error)
    }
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
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    const hour = String(date.getHours()).padStart(2, '0')
    const minute = String(date.getMinutes()).padStart(2, '0')
    return `${month}/${day} ${hour}:${minute}`
  }

  handleRefresh = () => {
    this.fetchBackupList()
  }

  // 处理筛选变化
  handleFilterChange = (key, value) => {
    this.setState({ [key]: value }, () => {
      this.fetchBackupList()
    })
  }

  // 删除备份
  handleDeleteBackup = async (record) => {
    try {
      const res = await deleteBackup(record.id)
      if (res.status === 200) {
        message.success('删除成功')
        this.fetchBackupList()
      } else {
        message.error(res.message || '删除失败')
      }
    } catch (error) {
      message.error('删除失败')
      console.error(error)
    }
  }

  // 下载备份
  handleDownloadBackup = async (record) => {
    const url = getBackupDownloadUrl(record.id)
    try {
      const response = await fetch(url, {
        method: 'GET',
        credentials: 'include', // 携带 cookie
      })
      if (!response.ok) {
        throw new Error('下载失败')
      }
      const blob = await response.blob()
      const downloadUrl = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = downloadUrl
      link.download = `${record.name || 'backup'}.tar.gz`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(downloadUrl)
    } catch (error) {
      message.error('下载失败')
      console.error(error)
    }
  }

  // 打开手动备份弹窗
  handleOpenManualBackup = () => {
    this.setState({ manualBackupVisible: true })
  }

  // 关闭手动备份弹窗
  handleCloseManualBackup = () => {
    this.setState({ manualBackupVisible: false })
  }

  // 创建备份成功后刷新列表
  handleCreateBackup = () => {
    this.handleCloseManualBackup()
    this.fetchBackupList()
  }

  // 打开S3存储管理弹窗
  handleOpenS3Storage = () => {
    this.setState({ s3StorageVisible: true })
  }

  // 关闭S3存储管理弹窗
  handleCloseS3Storage = () => {
    this.setState({ s3StorageVisible: false })
  }

  // 打开自动备份策略弹窗
  handleOpenAutoBackup = () => {
    this.setState({ autoBackupVisible: true })
  }

  // 关闭自动备份策略弹窗
  handleCloseAutoBackup = () => {
    this.setState({ autoBackupVisible: false })
  }

  // 保存自动备份策略成功后关闭弹窗
  handleSaveAutoBackup = () => {
    this.handleCloseAutoBackup()
  }

  // 渲染类型标签
  renderTypeTag = (type) => {
    if (type === 'manual') {
      return <Tag color="blue">手动备份</Tag>
    }
    return <Tag color="green">自动备份</Tag>
  }

  // 渲染状态
  renderStatus = (status) => {
    switch (status) {
      case 'completed':
        return (
          <span className={styles.statusCompleted}>
            <CheckCircleOutlined /> 完成
          </span>
        )
      case 'running':
        return (
          <span className={styles.statusRunning}>
            <SyncOutlined spin /> 备份中
          </span>
        )
      case 'failed':
        return (
          <span className={styles.statusFailed}>
            <CloseCircleOutlined /> 失败
          </span>
        )
      default:
        return '-'
    }
  }

  render() {
    const { onViewDetail } = this.props
    const { storageFilter, statusFilter, typeFilter, lastRefreshTime, dataSource, storageOptions, loading, manualBackupVisible, s3StorageVisible, autoBackupVisible } = this.state

    const columns = [
      {
        title: '备份名称',
        dataIndex: 'name',
        key: 'name',
        render: (text, record) => (
          <a onClick={() => onViewDetail && onViewDetail(record)}>{text}</a>
        ),
      },
      {
        title: '类型',
        dataIndex: 'type',
        key: 'type',
        render: (type) => this.renderTypeTag(type),
      },
      {
        title: '存储源',
        dataIndex: 'storageId',
        key: 'storageId',
        render: (storageId) => {
          const storage = storageOptions.find(s => s.value === storageId)
          return <Tag>{storage?.label || storageId || '-'}</Tag>
        },
      },
      {
        title: '状态',
        dataIndex: 'status',
        key: 'status',
        render: (status) => this.renderStatus(status),
      },
      {
        title: '大小',
        dataIndex: 'size',
        key: 'size',
      },
      {
        title: '创建时间',
        dataIndex: 'createdTime',
        key: 'createdTime',
      },
      {
        title: '操作',
        key: 'action',
        render: (_, record) => {
          const items = [
            {
              key: 'view',
              icon: <EyeOutlined />,
              label: '查看',
              onClick: () => onViewDetail && onViewDetail(record),
            },
            {
              key: 'download',
              icon: <DownloadOutlined />,
              label: '下载',
              disabled: record.status !== 'completed',
              onClick: () => this.handleDownloadBackup(record),
            },
            {
              key: 'restore',
              icon: <UndoOutlined />,
              label: '恢复此备份',
              disabled: record.status !== 'completed',
              onClick: () => {
                const { onRestoreBackup } = this.props
                onRestoreBackup && onRestoreBackup(record)
              },
            },
            {
              key: 'delete',
              icon: <DeleteOutlined />,
              label: '删除',
              danger: true,
              onClick: () => this.handleDeleteBackup(record),
            },
          ]
          return (
            <Dropdown menu={{ items }} trigger={['hover']}>
              <EllipsisOutlined className={styles.actionIcon} />
            </Dropdown>
          )
        },
      },
    ]

    return (
      <div className={styles.container}>
        {/* 顶部操作栏 */}
        <div className={styles.toolbar}>
          <Space size="middle">
            <span>存储源:</span>
            <Select
              value={storageFilter}
              onChange={(value) => this.handleFilterChange('storageFilter', value)}
              style={{ width: 150 }}
              options={storageOptions}
            />
            <span>状态:</span>
            <Select
              value={statusFilter}
              onChange={(value) => this.handleFilterChange('statusFilter', value)}
              style={{ width: 120 }}
              options={[
                { value: 'all', label: '全部' },
                { value: 'completed', label: '完成' },
                { value: 'running', label: '备份中' },
                { value: 'failed', label: '失败' },
              ]}
            />
            <span>类型:</span>
            <Select
              value={typeFilter}
              onChange={(value) => this.handleFilterChange('typeFilter', value)}
              style={{ width: 120 }}
              options={[
                { value: 'all', label: '全部' },
                { value: 'manual', label: '手动备份' },
                { value: 'scheduled', label: '自动备份' },
              ]}
            />
            <div className={styles.refreshInfo}>
              <span>最后刷新: {lastRefreshTime}</span>
              <ReloadOutlined className={styles.refreshIcon} onClick={this.handleRefresh} />
            </div>
          </Space>
          <Space>
            <Button type="primary" icon={<PlusOutlined />} onClick={this.handleOpenManualBackup}>
              手动备份
            </Button>
            <Button icon={<CalendarOutlined />} onClick={this.handleOpenAutoBackup}>自动化备份策略</Button>
            <Button icon={<CloudServerOutlined />} onClick={this.handleOpenS3Storage}>管理S3存储</Button>
          </Space>
        </div>

        {/* 备份列表 */}
        <div className={styles.listSection}>
          <Spin spinning={loading}>
            <Table
              columns={columns}
              dataSource={dataSource}
              pagination={false}
            />
          </Spin>
        </div>

        {/* 手动备份弹窗 */}
        <ManualBackupModal
          open={manualBackupVisible}
          onCancel={this.handleCloseManualBackup}
          onOk={this.handleCreateBackup}
        />

        {/* S3存储管理弹窗 */}
        <S3StorageModal
          open={s3StorageVisible}
          onCancel={this.handleCloseS3Storage}
        />

        {/* 自动化备份策略弹窗 */}
        <AutoBackupModal
          open={autoBackupVisible}
          onCancel={this.handleCloseAutoBackup}
          onOk={this.handleSaveAutoBackup}
        />
      </div>
    )
  }
}
