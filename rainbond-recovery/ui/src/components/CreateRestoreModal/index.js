import React, { Component } from 'react'
import { Modal, Button, Form, Select, Tag, Space, Alert, Upload, Spin, Input, message } from 'antd'
import {
  CloudDownloadOutlined,
  DatabaseOutlined,
  UploadOutlined,
  TeamOutlined,
  UserOutlined,
  AppstoreOutlined,
  BlockOutlined,
  HddOutlined,
  RightOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
} from '@ant-design/icons'
import {
  getStorageList,
  getRestoreBackups,
  createRestore,
  uploadBackup,
} from '@/api'
import styles from './index.less'

export default class CreateRestoreModal extends Component {
  formRef = React.createRef()

  constructor(props) {
    super(props)
    this.state = {
      sourceType: null, // 'local' | 's3' | 'upload'
      selectedStorage: null,
      selectedBackup: null,
      uploadedBackup: null, // 上传模式下的备份信息
      systemStorageList: [], // 本地存储列表 (is_system=system)
      userStorageList: [],   // S3存储列表 (is_system=user)
      backupList: [],
      loading: false,
      loadingBackups: false,
      uploading: false,
      submitting: false,
      // 二次确认弹窗
      confirmModalVisible: false,
      confirmText: '',
    }
    this.CONFIRM_KEYWORD = '确认' // 确认关键词
  }

  componentDidUpdate(prevProps) {
    const { open, initialBackupData } = this.props
    if (open && !prevProps.open) {
      // 弹窗打开时重置状态并加载数据
      this.setState({
        sourceType: null,
        selectedStorage: null,
        selectedBackup: null,
        uploadedBackup: null,
        backupList: [],
        confirmModalVisible: false,
        confirmText: '',
      })
      this.formRef.current?.resetFields()
      // 如果有初始备份数据，加载存储列表后自动回填
      if (initialBackupData) {
        this.fetchStorageListAndAutoFill(initialBackupData)
      } else {
        this.fetchStorageList()
      }
    }
  }

  // 获取存储列表（本地存储和S3存储）
  fetchStorageList = async () => {
    this.setState({ loading: true })
    try {
      // 并行获取本地存储和S3存储列表
      const [systemRes, userRes] = await Promise.all([
        getStorageList({ type: 'system' }),
        getStorageList({ type: 'user' }),
      ])

      let systemStorageList = []
      let userStorageList = []

      if (systemRes.status === 200) {
        systemStorageList = (systemRes.data?.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          url: item.endpoint,
          bucket: item.bucket,
          isDefault: item.is_default,
        }))
      }

      if (userRes.status === 200) {
        userStorageList = (userRes.data?.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          url: item.endpoint,
          bucket: item.bucket,
          isDefault: item.is_default,
        }))
      }

      // 设置默认选中的恢复方式（优先本地 > S3 > 上传）
      let defaultSourceType = 'upload'
      if (systemStorageList.length > 0) {
        defaultSourceType = 'local'
      } else if (userStorageList.length > 0) {
        defaultSourceType = 's3'
      }

      this.setState({
        systemStorageList,
        userStorageList,
        sourceType: defaultSourceType,
      })

      // 如果默认是本地恢复，自动选中第一个存储并加载备份列表
      if (defaultSourceType === 'local' && systemStorageList.length > 0) {
        const firstStorage = systemStorageList[0]
        this.setState({ selectedStorage: firstStorage })
        this.formRef.current?.setFieldValue('storage', firstStorage.storage_id)
        this.fetchBackupListAndAutoSelectFirst(firstStorage.storage_id)
      }

      // 如果默认是S3恢复，自动选中第一个存储并加载备份列表
      if (defaultSourceType === 's3' && userStorageList.length > 0) {
        const firstStorage = userStorageList[0]
        this.setState({ selectedStorage: firstStorage })
        this.formRef.current?.setFieldValue('storage', firstStorage.storage_id)
        this.fetchBackupListAndAutoSelectFirst(firstStorage.storage_id)
      }
    } catch (error) {
      message.error('获取存储列表失败')
      console.error(error)
    } finally {
      this.setState({ loading: false })
    }
  }

  // 获取存储列表并自动回填（从备份管理跳转过来时使用）
  fetchStorageListAndAutoFill = async (backupData) => {
    this.setState({ loading: true })
    try {
      // 并行获取本地存储和S3存储列表
      const [systemRes, userRes] = await Promise.all([
        getStorageList({ type: 'system' }),
        getStorageList({ type: 'user' }),
      ])

      let systemStorageList = []
      let userStorageList = []

      if (systemRes.status === 200) {
        systemStorageList = (systemRes.data?.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          url: item.endpoint,
          bucket: item.bucket,
          isDefault: item.is_default,
        }))
      }

      if (userRes.status === 200) {
        userStorageList = (userRes.data?.data || []).map(item => ({
          id: item.id,
          storage_id: item.storage_id,
          name: item.storage_name,
          url: item.endpoint,
          bucket: item.bucket,
          isDefault: item.is_default,
        }))
      }

      // 根据 backupData.storageId 判断是本地存储还是S3存储
      const targetStorageId = backupData.storageId
      let sourceType = 'upload'
      let selectedStorage = null

      // 先在本地存储中查找
      const systemStorage = systemStorageList.find(s => s.storage_id === targetStorageId)
      if (systemStorage) {
        sourceType = 'local'
        selectedStorage = systemStorage
      } else {
        // 再在S3存储中查找
        const userStorage = userStorageList.find(s => s.storage_id === targetStorageId)
        if (userStorage) {
          sourceType = 's3'
          selectedStorage = userStorage
        }
      }

      this.setState({
        systemStorageList,
        userStorageList,
        sourceType,
        selectedStorage,
      })

      // 如果找到了存储，自动加载备份列表并选中对应备份
      if (selectedStorage) {
        // 设置表单值
        this.formRef.current?.setFieldValue('storage', targetStorageId)
        // 加载备份列表并自动选中
        this.fetchBackupListAndAutoSelect(targetStorageId, backupData.backupId)
      }
    } catch (error) {
      message.error('获取存储列表失败')
      console.error(error)
    } finally {
      this.setState({ loading: false })
    }
  }

  // 获取备份列表并自动选中指定备份
  fetchBackupListAndAutoSelect = async (storageId, targetBackupId) => {
    this.setState({ loadingBackups: true })
    try {
      const res = await getRestoreBackups(storageId)
      if (res.status === 200) {
        const resData = res.data?.data || {}
        const backupList = (resData.backups || []).map(item => ({
          id: item.backup_id,
          backup_id: item.backup_id,
          name: item.backup_name,
          type: item.backup_type,
          size: item.backup_size ? this.formatFileSize(item.backup_size) : '-',
          time: this.formatTime(item.created_at),
          storage: resData.storage_name,
          stats: {
            teams: item.tenant_count || 0,
            users: item.user_count || 0,
            apps: item.app_count || 0,
            components: item.service_count || 0,
            volumes: item.pvc_count || 0,
          },
        }))

        // 查找并选中目标备份
        const targetBackup = backupList.find(b => b.backup_id === targetBackupId)

        this.setState({
          backupList,
          selectedBackup: targetBackup || null,
        })

        // 设置表单值
        if (targetBackup) {
          this.formRef.current?.setFieldValue('backup', targetBackup.id)
        }
      } else {
        message.error(res.data?.message || '获取备份列表失败')
      }
    } catch (error) {
      message.error('获取备份列表失败')
      console.error(error)
    } finally {
      this.setState({ loadingBackups: false })
    }
  }

  // 获取存储中的备份列表
  fetchBackupList = async (storageId) => {
    this.setState({ loadingBackups: true })
    try {
      const res = await getRestoreBackups(storageId)
      if (res.status === 200) {
        const resData = res.data?.data || {}
        const backupList = (resData.backups || []).map(item => ({
          id: item.backup_id,
          backup_id: item.backup_id,
          name: item.backup_name,
          type: item.backup_type,
          size: item.backup_size ? this.formatFileSize(item.backup_size) : '-',
          time: this.formatTime(item.created_at),
          storage: resData.storage_name,
          stats: {
            teams: item.tenant_count || 0,
            users: item.user_count || 0,
            apps: item.app_count || 0,
            components: item.service_count || 0,
            volumes: item.pvc_count || 0,
          },
        }))
        this.setState({ backupList })
      } else {
        message.error(res.data?.message || '获取备份列表失败')
      }
    } catch (error) {
      message.error('获取备份列表失败')
      console.error(error)
    } finally {
      this.setState({ loadingBackups: false })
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
    return date.toLocaleString('zh-CN')
  }

  handleSourceTypeChange = (type) => {
    const { systemStorageList, userStorageList } = this.state
    this.setState({
      sourceType: type,
      selectedStorage: null,
      selectedBackup: null,
      uploadedBackup: null,
      backupList: [],
    })
    this.formRef.current?.resetFields()

    // 如果选择本地恢复且有本地存储，自动选中第一个存储并加载备份列表
    if (type === 'local' && systemStorageList.length > 0) {
      const firstStorage = systemStorageList[0]
      this.setState({ selectedStorage: firstStorage })
      this.formRef.current?.setFieldValue('storage', firstStorage.storage_id)
      this.fetchBackupListAndAutoSelectFirst(firstStorage.storage_id)
    }

    // 如果选择S3恢复且有S3存储，自动选中第一个存储并加载备份列表
    if (type === 's3' && userStorageList.length > 0) {
      const firstStorage = userStorageList[0]
      this.setState({ selectedStorage: firstStorage })
      this.formRef.current?.setFieldValue('storage', firstStorage.storage_id)
      this.fetchBackupListAndAutoSelectFirst(firstStorage.storage_id)
    }
  }

  // 获取备份列表并自动选中第一个
  fetchBackupListAndAutoSelectFirst = async (storageId) => {
    this.setState({ loadingBackups: true })
    try {
      const res = await getRestoreBackups(storageId)
      if (res.status === 200) {
        const resData = res.data?.data || {}
        const backupList = (resData.backups || []).map(item => ({
          id: item.backup_id,
          backup_id: item.backup_id,
          name: item.backup_name,
          type: item.backup_type,
          size: item.backup_size ? this.formatFileSize(item.backup_size) : '-',
          time: this.formatTime(item.created_at),
          storage: resData.storage_name,
          stats: {
            teams: item.tenant_count || 0,
            users: item.user_count || 0,
            apps: item.app_count || 0,
            components: item.service_count || 0,
            volumes: item.pvc_count || 0,
          },
        }))

        // 自动选中第一个备份
        const firstBackup = backupList.length > 0 ? backupList[0] : null

        this.setState({
          backupList,
          selectedBackup: firstBackup,
        })

        // 设置表单值
        if (firstBackup) {
          this.formRef.current?.setFieldValue('backup', firstBackup.id)
        }
      } else {
        message.error(res.data?.message || '获取备份列表失败')
      }
    } catch (error) {
      message.error('获取备份列表失败')
      console.error(error)
    } finally {
      this.setState({ loadingBackups: false })
    }
  }

  handleStorageChange = (storageId) => {
    const { sourceType, systemStorageList, userStorageList } = this.state
    // 根据当前恢复方式选择对应的存储列表
    const storageList = sourceType === 'local' ? systemStorageList : userStorageList
    const storage = storageList.find((item) => item.storage_id === storageId)
    this.setState({
      selectedStorage: storage,
      selectedBackup: null,
      backupList: [],
    })
    this.formRef.current?.setFieldValue('backup', undefined)
    // 加载该存储下的备份列表并自动选中第一个
    this.fetchBackupListAndAutoSelectFirst(storageId)
  }

  handleBackupChange = (backupId) => {
    const { backupList } = this.state
    const backup = backupList.find((item) => item.id === backupId)
    this.setState({ selectedBackup: backup })
  }

  // 处理文件上传状态变化
  handleUploadChange = (info) => {
    const { file } = info

    if (file.status === 'uploading') {
      this.setState({ uploading: true })
      return
    }

    if (file.status === 'done') {
      // 上传成功，处理返回数据
      const res = file.response
      if (res?.code === 200) {
        const data = res.data
        // 将返回数据转换为预览格式
        const uploadedBackup = {
          id: data.id,
          backup_id: data.backup_id,
          name: data.backup_name,
          type: data.backup_type,
          sourceType: data.source_type,
          size: this.formatFileSize(data.backup_size),
          time: this.formatTime(data.created_at),
          localPath: data.local_path,
          storage: '本地上传',
          stats: {
            teams: data.tenant_count || 0,
            users: data.user_count || 0,
            apps: data.app_count || 0,
            components: data.component_count || 0,
            plugins: data.plugin_count || 0,
            configGroups: data.config_group_count || 0,
            gatewayRules: data.gateway_rule_count || 0,
            volumes: data.pvc_count || 0,
            pvs: data.pv_count || 0,
          },
        }
        this.setState({ uploadedBackup, uploading: false })
        message.success('备份文件上传成功')
      } else {
        this.setState({ uploading: false })
        message.error(res?.message || '上传备份文件失败')
      }
    } else if (file.status === 'error') {
      this.setState({ uploading: false })
      message.error('上传备份文件失败')
    }
  }

  // 点击开始恢复按钮，先验证表单，再弹出二次确认
  handleSubmit = async () => {
    const { sourceType, uploadedBackup } = this.state
    try {
      if (sourceType === 'local' || sourceType === 's3') {
        // 先验证表单
        await this.formRef.current?.validateFields()
      } else {
        // 上传模式验证是否已上传文件
        if (!uploadedBackup) {
          message.error('请先上传备份文件')
          return
        }
      }
      // 验证通过，显示二次确认弹窗
      this.setState({ confirmModalVisible: true, confirmText: '' })
    } catch (error) {
      // 表单验证失败，不处理
    }
  }

  // 关闭二次确认弹窗
  handleCloseConfirmModal = () => {
    this.setState({ confirmModalVisible: false, confirmText: '' })
  }

  // 确认输入变化
  handleConfirmTextChange = (e) => {
    this.setState({ confirmText: e.target.value })
  }

  // 执行恢复操作
  handleConfirmRestore = async () => {
    const { onOk } = this.props
    const { sourceType, selectedBackup, uploadedBackup, confirmText } = this.state

    // 再次验证确认文字
    if (confirmText !== this.CONFIRM_KEYWORD) {
      message.error(`请输入 ${this.CONFIRM_KEYWORD} 确认操作`)
      return
    }

    try {
      this.setState({ submitting: true })

      let requestData
      if (sourceType === 'local' || sourceType === 's3') {
        const values = await this.formRef.current?.validateFields()
        // 从本地或S3存储恢复
        requestData = {
          backup_id: selectedBackup?.backup_id || selectedBackup?.id,
          storage_id: values.storage,
        }
      } else {
        // 从上传的备份恢复
        requestData = {
          backup_id: uploadedBackup.backup_id,
        }
      }

      const res = await createRestore(requestData)

      if (res.status === 200) {
        message.success('恢复任务创建成功')
        this.setState({ confirmModalVisible: false, confirmText: '' })
        onOk && onOk()
      } else {
        message.error(res.data?.message || '创建恢复任务失败')
      }
    } catch (error) {
      if (error.errorFields) {
        return
      }
      message.error('创建恢复任务失败')
      console.error(error)
    } finally {
      this.setState({ submitting: false })
    }
  }

  // 获取当前步骤
  getCurrentStep = () => {
    const { selectedStorage, selectedBackup } = this.state
    if (selectedBackup) return 3
    if (selectedStorage) return 2
    return 1
  }

  // 渲染步骤状态样式
  getStepClassName = (step) => {
    const currentStep = this.getCurrentStep()
    if (step < currentStep) return styles.stepCompleted
    if (step === currentStep) return styles.stepActive
    return styles.stepPending
  }

  render() {
    const { open, onCancel } = this.props
    const { sourceType, selectedStorage, selectedBackup, uploadedBackup, systemStorageList, userStorageList, backupList, loading, loadingBackups, uploading, submitting, confirmModalVisible, confirmText } = this.state

    // 当前要显示的备份信息（本地/S3模式用selectedBackup，上传模式用uploadedBackup）
    const currentBackup = (sourceType === 'local' || sourceType === 's3') ? selectedBackup : uploadedBackup

    // 根据当前恢复方式选择对应的存储列表
    const currentStorageList = sourceType === 'local' ? systemStorageList : userStorageList
    const storageOptions = currentStorageList.map((storage) => ({
      value: storage.storage_id,
      label: storage.name,
      storage,
    }))

    const backupOptions = backupList.map((backup) => ({
      value: backup.id,
      label: backup.name,
      backup,
    }))

    return (
    <>
      <Modal
        title={
          <div className={styles.modalTitle}>
            <CloudDownloadOutlined className={styles.titleIcon} />
              <div className={styles.titleText}>创建恢复任务</div>
          </div>
        }
        open={open}
        onCancel={onCancel}
        width={560}
        footer={
          <div className={styles.footer}>
            <Button onClick={onCancel} disabled={submitting}>取消</Button>
            <Button type="primary" onClick={this.handleSubmit} loading={submitting}>
              开始恢复
            </Button>
          </div>
        }
      >
        <Spin spinning={loading}>
          {/* 恢复来源 */}
          <div className={styles.section}>
            <div className={styles.sectionTitle}>恢复来源</div>
            <div className={styles.sourceCards}>
              {/* 本地恢复 - 仅当有本地存储时显示 */}
              {systemStorageList.length > 0 && (
                <div
                  className={`${styles.sourceCard} ${sourceType === 'local' ? styles.sourceCardActive : ''}`}
                  onClick={() => this.handleSourceTypeChange('local')}
                >
                  <DatabaseOutlined className={styles.sourceIcon} />
                  <span>从本地恢复</span>
                </div>
              )}
              {/* S3恢复 - 仅当有S3存储时显示 */}
              {userStorageList.length > 0 && (
                <div
                  className={`${styles.sourceCard} ${sourceType === 's3' ? styles.sourceCardActive : ''}`}
                  onClick={() => this.handleSourceTypeChange('s3')}
                >
                  <CloudDownloadOutlined className={styles.sourceIcon} />
                  <span>从 S3 存储恢复</span>
                </div>
              )}
              {/* 上传文件恢复 - 始终显示 */}
              <div
                className={`${styles.sourceCard} ${sourceType === 'upload' ? styles.sourceCardActive : ''}`}
                onClick={() => this.handleSourceTypeChange('upload')}
              >
                <UploadOutlined className={styles.sourceIcon} />
                <span>上传备份文件</span>
              </div>
            </div>
          </div>

          {/* 本地/S3 存储恢复模式 */}
          {(sourceType === 'local' || sourceType === 's3') && (
            <>
              {/* 步骤指示器 */}
              <div className={styles.steps}>
                <Space>
                  <span className={`${styles.stepItem} ${this.getStepClassName(1)}`}>
                    <span className={styles.stepNumber}>1</span>
                    <span className={styles.stepText}>选择存储</span>
                  </span>
                  <RightOutlined className={styles.stepArrow} />
                  <span className={`${styles.stepItem} ${this.getStepClassName(2)}`}>
                    <span className={styles.stepNumber}>2</span>
                    <span className={styles.stepText}>选择备份</span>
                  </span>
                  <RightOutlined className={styles.stepArrow} />
                  <span className={`${styles.stepItem} ${this.getStepClassName(3)}`}>
                    <span className={styles.stepNumber}>3</span>
                    <span className={styles.stepText}>确认恢复</span>
                  </span>
                </Space>
              </div>

              <Form ref={this.formRef} layout="vertical">
                {/* 选择存储源 */}
                <Form.Item
                  label={sourceType === 'local' ? '选择本地存储' : '选择 S3 存储'}
                  name="storage"
                  rules={[{ required: true, message: '请选择存储源' }]}
                >
                  <Select
                    placeholder="请选择存储源"
                    options={storageOptions}
                    onChange={this.handleStorageChange}
                    disabled={sourceType === 'local'}
                    popupMatchSelectWidth={false}
                    optionRender={(option) => (
                      <div className={styles.storageOption}>
                        <DatabaseOutlined className={styles.optionIcon} />
                        <span className={styles.optionName}>{option.data.storage.name}</span>
                        {option.data.storage.url && (
                          <span className={styles.optionUrl}>- {option.data.storage.url}</span>
                        )}
                        {option.data.storage.isDefault && <Tag color="blue">默认</Tag>}
                      </div>
                    )}
                  />
                </Form.Item>

                {/* 选择备份 - 只有选择了存储后才显示 */}
                {selectedStorage && (
                  <Spin spinning={loadingBackups}>
                    <Form.Item
                      label="选择备份"
                      name="backup"
                      rules={[{ required: true, message: '请选择备份' }]}
                    >
                      <Select
                        placeholder="请选择备份"
                        options={backupOptions}
                        onChange={this.handleBackupChange}
                        optionRender={(option) => (
                          <div className={styles.backupOption}>
                            <span className={styles.backupName}>{option.data.backup.name}</span>
                            <Tag color={option.data.backup.type === 'manual' ? 'blue' : 'green'}>
                              {option.data.backup.type === 'manual' ? '手动' : '自动'}
                            </Tag>
                            <span className={styles.backupSize}>{option.data.backup.size}</span>
                          </div>
                        )}
                      />
                    </Form.Item>
                  </Spin>
                )}
              </Form>
            </>
          )}

          {/* 上传备份文件模式 */}
          {sourceType === 'upload' && (
            <div className={styles.section}>
              <div className={styles.sectionTitle}>上传备份文件</div>
              <Spin spinning={uploading}>
                <Upload.Dragger
                  name="file"
                  multiple={false}
                  // accept=".tar,.tar.gz,.tgz,.zip"
                  showUploadList={false}
                  action={uploadBackup()}
                  onChange={this.handleUploadChange}
                >
                  {uploadedBackup ? (
                    <>
                      <p className={styles.uploadIcon} style={{ color: '#52c41a' }}>
                        <CheckCircleOutlined />
                      </p>
                      <p className={styles.uploadText}>{uploadedBackup.name}</p>
                      <p className={styles.uploadHint}>文件上传成功，点击重新上传可替换</p>
                    </>
                  ) : (
                    <>
                      <p className={styles.uploadIcon}>
                        <UploadOutlined />
                      </p>
                      <p className={styles.uploadText}>点击或拖拽上传备份文件</p>
                      <p className={styles.uploadHint}>支持 .tar, .tar.gz, .tgz, .zip 格式</p>
                    </>
                  )}
                </Upload.Dragger>
              </Spin>
            </div>
          )}

          {/* 备份信息预览 - 选择了备份后显示 */}
          {currentBackup && (
            <div className={styles.previewCard}>
              <div className={styles.previewTitle}>备份信息预览</div>
              <div className={styles.previewInfo}>
                <div className={styles.previewRow}>
                  <span className={styles.previewLabel}>备份名称:</span>
                  <span className={styles.previewValue}>{currentBackup.name}</span>
                  <span className={styles.previewLabel}>备份大小:</span>
                  <span className={styles.previewValue}>{currentBackup.size}</span>
                </div>
                <div className={styles.previewRow}>
                  <span className={styles.previewLabel}>备份时间:</span>
                  <span className={styles.previewValue}>{currentBackup.time}</span>
                  <span className={styles.previewLabel}>来源:</span>
                  <Tag>{currentBackup.storage || selectedStorage?.name}</Tag>
                </div>
              </div>
              <div className={styles.previewStats}>
                <div className={styles.statsTitle}>备份数据统计</div>
                <div className={styles.statsRow}>
                  <span className={styles.statItem}>
                    <TeamOutlined /> {currentBackup.stats?.teams || 0} 团队
                  </span>
                  <span className={styles.statItem}>
                    <UserOutlined /> {currentBackup.stats?.users || 0} 用户
                  </span>
                  <span className={styles.statItem}>
                    <AppstoreOutlined /> {currentBackup.stats?.apps || 0} 应用
                  </span>
                  <span className={styles.statItem}>
                    <BlockOutlined /> {currentBackup.stats?.components || 0} 组件
                  </span>
                  <span className={styles.statItem}>
                    <HddOutlined /> {currentBackup.stats?.volumes || 0} 存储卷
                  </span>
                </div>
              </div>
            </div>
          )}


          {/* 警告提示 - 选择了备份后显示 */}
          {currentBackup && (
            <Alert
              message="恢复操作将把备份数据导入当平台，请确认后继续"
              type="warning"
              showIcon
            />
          )}
        </Spin>
      </Modal>

      {/* 二次确认弹窗 */}
      <Modal
        title={
          <div className={styles.confirmModalTitle}>
            <ExclamationCircleOutlined className={styles.confirmTitleIcon} />
            <span>确认执行恢复操作</span>
          </div>
        }
        open={confirmModalVisible}
        onCancel={this.handleCloseConfirmModal}
        width={480}
        footer={
          <div className={styles.footer}>
            <Button onClick={this.handleCloseConfirmModal} disabled={submitting}>取消</Button>
            <Button
              type="primary"
              danger
              onClick={this.handleConfirmRestore}
              loading={submitting}
              disabled={confirmText !== this.CONFIRM_KEYWORD}
            >
              确认恢复
            </Button>
          </div>
        }
      >
        <div className={styles.confirmContent}>
          <Alert
            message="危险操作警告"
            description={
              <div>
                <p>您即将执行平台恢复操作，此操作具有以下风险：</p>
                <ul className={styles.warningList}>
                  <li>恢复操作会将备份数据导入当前平台</li>
                  <li>恢复操作会覆盖现有的部分数据和配置</li>
                  <li>恢复操作一旦开始将无法撤销</li>
                </ul>
              </div>
            }
            type="error"
            showIcon
            icon={<ExclamationCircleOutlined />}
          />

          {currentBackup && (
            <div className={styles.confirmBackupInfo}>
              <div className={styles.confirmInfoTitle}>即将恢复的备份</div>
              <div className={styles.confirmInfoRow}>
                <span className={styles.confirmInfoLabel}>备份名称：</span>
                <span className={styles.confirmInfoValue}>{currentBackup.name}</span>
              </div>
              <div className={styles.confirmInfoRow}>
                <span className={styles.confirmInfoLabel}>备份大小：</span>
                <span className={styles.confirmInfoValue}>{currentBackup.size}</span>
              </div>
              <div className={styles.confirmInfoRow}>
                <span className={styles.confirmInfoLabel}>备份时间：</span>
                <span className={styles.confirmInfoValue}>{currentBackup.time}</span>
              </div>
            </div>
          )}

          <div className={styles.confirmInputSection}>
            <div className={styles.confirmInputLabel}>
              请输入 <span className={styles.confirmKeyword}>{this.CONFIRM_KEYWORD}</span> 确认执行此操作
            </div>
            <Input
              placeholder={`请输入 ${this.CONFIRM_KEYWORD}`}
              value={confirmText}
              onChange={this.handleConfirmTextChange}
              status={confirmText && confirmText !== this.CONFIRM_KEYWORD ? 'error' : ''}
            />
          </div>
        </div>
      </Modal>
    </>
    )
  }
}
