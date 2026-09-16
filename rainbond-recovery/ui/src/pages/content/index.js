import React, { Component } from 'react'
import { Tabs } from 'antd'
import styles from './index.less'
import BackupManagement from './components/BackupManagement'
import RecoveryManagement from './components/RecoveryManagement'
import BackupDetail from './components/BackupDetail'
import RecoveryDetail from './components/RecoveryDetail'

// 页面类型常量
const PAGE_TYPE = {
  BACKUP_LIST: 'backupList',
  RECOVERY_LIST: 'recoveryList',
  BACKUP_DETAIL: 'backupDetail',
  RECOVERY_DETAIL: 'recoveryDetail',
}

export default class index extends Component {
  constructor(props) {
    super(props)
    const defaultTab = this.getDefaultTab()
    this.state = {
      activeKey: defaultTab,
      currentPage: defaultTab === 'backup' ? PAGE_TYPE.BACKUP_LIST : PAGE_TYPE.RECOVERY_LIST,
      detailData: null,
      restoreBackupData: null, // 用于从备份管理跳转恢复时携带的备份数据
    }
  }

  // 从地址栏获取默认 tab
  getDefaultTab = () => {
    const hash = window.location.hash
    const searchParams = new URLSearchParams(hash.split('?')[1] || '')
    const recoveryTab = searchParams.get('recoveryTab')
    // 如果 recoveryTab 参数值为 'recovery'，则默认进入恢复管理
    return recoveryTab === 'recovery' ? 'recovery' : 'backup'
  }

  handleTabChange = (key) => {
    this.setState({
      activeKey: key,
      currentPage: key === 'backup' ? PAGE_TYPE.BACKUP_LIST : PAGE_TYPE.RECOVERY_LIST,
      detailData: null,
      restoreBackupData: null,
    })
  }

  // 从备份管理跳转到恢复管理并创建恢复任务
  handleRestoreBackup = (backupRecord) => {
    this.setState({
      activeKey: 'recovery',
      currentPage: PAGE_TYPE.RECOVERY_LIST,
      detailData: null,
      restoreBackupData: backupRecord,
    })
  }

  // 清除恢复备份数据（弹窗关闭后调用）
  handleClearRestoreBackupData = () => {
    this.setState({ restoreBackupData: null })
  }

  // 跳转到备份详情
  handleViewBackupDetail = (record) => {
    this.setState({
      currentPage: PAGE_TYPE.BACKUP_DETAIL,
      detailData: record,
    })
  }

  // 跳转到恢复详情
  handleViewRecoveryDetail = (record) => {
    this.setState({
      currentPage: PAGE_TYPE.RECOVERY_DETAIL,
      detailData: record,
    })
  }

  // 返回列表页
  handleBackToList = () => {
    const { activeKey } = this.state
    this.setState({
      currentPage: activeKey === 'backup' ? PAGE_TYPE.BACKUP_LIST : PAGE_TYPE.RECOVERY_LIST,
      detailData: null,
    })
  }

  // 渲染内容区域
  renderContent = () => {
    const { currentPage, detailData } = this.state
    switch (currentPage) {
      case PAGE_TYPE.BACKUP_DETAIL:
        return <BackupDetail onBack={this.handleBackToList} detailData={detailData} />
      case PAGE_TYPE.RECOVERY_DETAIL:
        return <RecoveryDetail onBack={this.handleBackToList} detailData={detailData} />
      default:
        return null
    }
  }

  // 是否显示详情页
  isDetailPage = () => {
    const { currentPage } = this.state
    return currentPage === PAGE_TYPE.BACKUP_DETAIL || currentPage === PAGE_TYPE.RECOVERY_DETAIL
  }

  render() {
    const { activeKey, restoreBackupData } = this.state
    const tabItems = [
      {
        key: 'backup',
        label: '备份管理',
        children: (
          <BackupManagement
            onViewDetail={this.handleViewBackupDetail}
            onRestoreBackup={this.handleRestoreBackup}
          />
        ),
      },
      {
        key: 'recovery',
        label: '恢复管理',
        children: (
          <RecoveryManagement
            onViewDetail={this.handleViewRecoveryDetail}
            restoreBackupData={restoreBackupData}
            onClearRestoreBackupData={this.handleClearRestoreBackupData}
          />
        ),
      },
    ]

    return (
      <div className={styles.container}>
        {this.isDetailPage() ? (
          <div className={styles.content}>
            {this.renderContent()}
          </div>
        ) : (
          <Tabs
            activeKey={activeKey}
            onChange={this.handleTabChange}
            items={tabItems}
            className={styles.tabBarStyle}
          />
        )}
      </div>
    )
  }
}
