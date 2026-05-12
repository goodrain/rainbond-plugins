import React, { Component } from 'react'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Modal,
  Progress,
  Space,
  Spin,
  Table,
  Tag,
  Tabs,
  Typography,
  Upload,
  notification,
} from 'antd'
import {
  ClockCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  ExportOutlined,
  EyeOutlined,
  ImportOutlined,
  ReloadOutlined,
  SearchOutlined,
  TagsOutlined,
  UploadOutlined,
} from '@ant-design/icons'
import intl from 'react-intl-universal'
import {
  createExportTask,
  createImportPreview,
  createImportTask,
  deleteImage,
  downloadExportTask,
  fetchImageDetail,
  fetchExportTasks,
  fetchImageHubStatus,
  fetchImages,
  fetchImportTasks,
  retagImage,
} from '../../api'
import styles from './index.less'

const { Paragraph, Text, Title } = Typography
const EXPORT_TASK_POLL_INTERVAL = 4000

const buildErrorMessage = error => {
  return error?.response?.data?.message || error?.message || intl.get('common.requestFailed')
}

const buildTaskDownloadFilename = (headers = {}) => {
  const disposition = headers['content-disposition'] || headers['Content-Disposition'] || ''
  const matched = disposition.match(/filename="?([^"]+)"?/)
  if (matched && matched[1]) {
    return matched[1]
  }
  return 'rainbond-hub-export.tar'
}

const getMediaPreset = mediaType => {
  if (!mediaType) {
    return { label: 'Unknown', color: 'default' }
  }
  if (mediaType.indexOf('oci') > -1) {
    return { label: 'OCI', color: 'processing' }
  }
  if (mediaType.indexOf('docker') > -1) {
    return { label: 'Docker', color: 'success' }
  }
  return { label: 'Other', color: 'default' }
}

const truncateDigest = digest => {
  if (!digest || digest.length <= 26) {
    return digest || '-'
  }
  return `${digest.slice(0, 22)}...`
}

const formatTaskTime = value => {
  if (!value) {
    return '-'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')} ${`${date.getHours()}`.padStart(2, '0')}:${`${date.getMinutes()}`.padStart(2, '0')}:${`${date.getSeconds()}`.padStart(2, '0')}`
}

export default class ContentPage extends Component {
  constructor(props) {
    super(props)
    this.state = {
      loading: true,
      busyAction: '',
      status: null,
      listError: '',
      images: [],
      pagination: {
        current: 1,
        pageSize: 20,
        total: 0,
      },
      filters: {
        repository: '',
        tag: '',
      },
      detailVisible: false,
      detailRecord: null,
      retagVisible: false,
      retagRecord: null,
      retagTargetTag: '',
      deleteSourceAfterRetag: false,
      importVisible: false,
      importStep: 'select',
      importPreview: null,
      importFile: null,
      importProgress: 0,
      importProgressStage: '',
      expandedImportTasks: {},
      selectedRowKeys: [],
      selectedRows: [],
      activeTaskTab: 'import',
      exportTasks: [],
      importTasks: [],
    }
  }

  setBusyAction = busyAction => {
    this.setState({ busyAction })
  }

  clearBusyAction = () => {
    this.setState({ busyAction: '' })
  }

  isBusy = action => this.state.busyAction === action

  componentDidMount() {
    this.loadData()
    this.loadBackgroundTasks()
    this.exportTaskTimer = setInterval(() => {
      this.loadBackgroundTasks()
    }, EXPORT_TASK_POLL_INTERVAL)
  }

  componentWillUnmount() {
    if (this.exportTaskTimer) {
      clearInterval(this.exportTaskTimer)
      this.exportTaskTimer = null
    }
  }

  loadData = async (page = this.state.pagination.current, pageSize = this.state.pagination.pageSize) => {
    this.setState({ loading: true })

    const [statusResult, imagesResult] = await Promise.allSettled([
      fetchImageHubStatus(this.props.baseInfo),
      fetchImages(this.props.baseInfo, {
        repository: this.state.filters.repository,
        tag: this.state.filters.tag,
        page,
        page_size: pageSize,
      }),
    ])

    const nextState = {
      loading: false,
      listError: '',
      selectedRowKeys: [],
      selectedRows: [],
    }

    if (statusResult.status === 'fulfilled') {
      nextState.status = statusResult.value
    } else {
      nextState.status = null
      nextState.listError = buildErrorMessage(statusResult.reason)
    }

    if (imagesResult.status === 'fulfilled') {
      nextState.images = imagesResult.value.items || []
      nextState.pagination = {
        current: imagesResult.value.page || page,
        pageSize: imagesResult.value.pageSize || pageSize,
        total: imagesResult.value.total || 0,
      }
    } else {
      nextState.images = []
      nextState.pagination = {
        current: page,
        pageSize,
        total: 0,
      }
      nextState.listError = buildErrorMessage(imagesResult.reason)
    }

    this.setState(nextState)
  }

  getGroupedTableData = () => {
    const grouped = {}
    const orderedRepositories = []

    this.state.images.forEach(item => {
      if (!grouped[item.repository]) {
        grouped[item.repository] = []
        orderedRepositories.push(item.repository)
      }
      grouped[item.repository].push(item)
    })

    const data = []
    orderedRepositories.forEach(repository => {
      grouped[repository].forEach((item, index) => {
        data.push({
          ...item,
          key: `${item.repository}:${item.tag}`,
          repositoryRowSpan: index === 0 ? grouped[repository].length : 0,
          repositoryCount: grouped[repository].length,
        })
      })
    })

    return data
  }

  handleSearch = () => {
    this.loadData(1, this.state.pagination.pageSize)
  }

  handleTableChange = pagination => {
    this.loadData(pagination.current, pagination.pageSize)
  }

  handleRowSelectionChange = (selectedRowKeys, selectedRows) => {
    this.setState({
      selectedRowKeys,
      selectedRows,
    })
  }

  loadBackgroundTasks = async () => {
    try {
      const [exportTasks, importTasks] = await Promise.all([
        fetchExportTasks(this.props.baseInfo),
        fetchImportTasks(this.props.baseInfo),
      ])
      this.setState({
        activeTaskTab:
          this.state.activeTaskTab === 'export' && (exportTasks || []).length > 0
            ? 'export'
            : 'import',
        exportTasks: exportTasks || [],
        importTasks: importTasks || [],
      })
    } catch (error) {
      this.setState({
        exportTasks: [],
        importTasks: [],
      })
    }
  }

  handleFilterChange = (key, value) => {
    this.setState({
      filters: {
        ...this.state.filters,
        [key]: value,
      },
    })
  }

  toggleImportTaskEntries = taskID => {
    this.setState(prevState => ({
      expandedImportTasks: {
        ...prevState.expandedImportTasks,
        [taskID]: !prevState.expandedImportTasks[taskID],
      },
    }))
  }

  handleViewDetail = async record => {
    this.setBusyAction('detail')
    try {
      const detailRecord = await fetchImageDetail(this.props.baseInfo, record.repository, record.tag)
      this.setState({
        detailVisible: true,
        detailRecord,
      })
      this.clearBusyAction()
    } catch (error) {
      this.clearBusyAction()
      notification.error({
        message: buildErrorMessage(error),
      })
    }
  }

  openRetagModal = record => {
    this.setState({
      retagVisible: true,
      retagRecord: record,
      retagTargetTag: '',
      deleteSourceAfterRetag: false,
    })
  }

  submitRetag = async () => {
    const { retagRecord, retagTargetTag, deleteSourceAfterRetag } = this.state
    if (!retagTargetTag) {
      notification.warning({ message: intl.get('common.required') })
      return
    }

    this.setBusyAction('retag')
    try {
      await retagImage(this.props.baseInfo, retagRecord.repository, {
        sourceTag: retagRecord.tag,
        targetTag: retagTargetTag,
        deleteSource: deleteSourceAfterRetag,
      })
      notification.success({ message: intl.get('retag.success') })
      this.setState({
        retagVisible: false,
      })
      this.clearBusyAction()
      this.loadData()
    } catch (error) {
      this.clearBusyAction()
      notification.error({
        message: buildErrorMessage(error),
      })
    }
  }

  handleDelete = record => {
    Modal.confirm({
      title: intl.get('actions.delete'),
      content: intl.get('delete.confirm', {
        repository: record.repository,
        tag: record.tag,
      }),
      okText: intl.get('common.confirm'),
      cancelText: intl.get('common.cancel'),
      onOk: async () => {
        try {
          await deleteImage(this.props.baseInfo, record.repository, record.tag)
          notification.success({ message: intl.get('delete.success') })
          this.loadData()
        } catch (error) {
          notification.error({
            message: buildErrorMessage(error),
          })
        }
      },
    })
  }

  handleExport = async record => {
    this.setBusyAction(`export:${record.key || `${record.repository}:${record.tag}`}`)
    try {
      await createExportTask(this.props.baseInfo, [
        {
          repository: record.repository,
          tag: record.tag,
        },
      ])
      notification.success({ message: intl.get('export.taskCreated') })
      this.clearBusyAction()
      this.loadBackgroundTasks()
    } catch (error) {
      this.clearBusyAction()
      notification.error({
        message: buildErrorMessage(error),
      })
    }
  }

  handleBatchExport = async () => {
    if (!this.state.selectedRows.length) {
      return
    }

    this.setBusyAction('batch-export')
    try {
      await createExportTask(
        this.props.baseInfo,
        this.state.selectedRows.map(item => ({
          repository: item.repository,
          tag: item.tag,
        }))
      )
      notification.success({ message: intl.get('export.taskCreated') })
      this.setState({
        selectedRowKeys: [],
        selectedRows: [],
      })
      this.clearBusyAction()
      this.loadBackgroundTasks()
    } catch (error) {
      this.clearBusyAction()
      notification.error({
        message: buildErrorMessage(error),
      })
    }
  }

  openImportModal = () => {
    this.setState({
      importVisible: true,
      importStep: 'select',
      importPreview: null,
      importFile: null,
      importProgress: 0,
      importProgressStage: '',
    })
  }

  submitImport = async () => {
    const { importFile, importPreview, importStep } = this.state

    if (importStep === 'select') {
      if (!importFile) {
        notification.warning({ message: intl.get('import.fileRequired') })
        return
      }

      const formData = new FormData()
      formData.append('file', importFile)

      this.setBusyAction('import-preview')
      try {
        const preview = await createImportPreview(this.props.baseInfo, formData, event => {
          const total = event && event.total ? event.total : 0
          const loaded = event && event.loaded ? event.loaded : 0
          if (total > 0) {
            const percent = Math.min(95, Math.max(1, Math.round((loaded / total) * 100)))
            this.setState({
              importProgress: percent,
              importProgressStage: intl.get('import.stage.uploading'),
            })
          }
        })
        this.setState({
          importStep: 'preview',
          importPreview: preview,
          importProgress: 100,
          importProgressStage: intl.get('import.stage.parsed'),
        })
        this.clearBusyAction()
      } catch (error) {
        this.setState({
          importProgress: 0,
          importProgressStage: '',
        })
        this.clearBusyAction()
        notification.error({
          message: buildErrorMessage(error),
        })
      }
      return
    }

    if (!importPreview?.id) {
      notification.warning({ message: intl.get('common.requestFailed') })
      return
    }

    this.setBusyAction('import-confirm')
    try {
      await createImportTask(this.props.baseInfo, importPreview.id)
      notification.success({ message: intl.get('import.taskCreated') })
      this.setState({
        importVisible: false,
        importStep: 'select',
        importPreview: null,
        importFile: null,
        importProgress: 0,
        importProgressStage: '',
      })
      this.clearBusyAction()
      this.loadBackgroundTasks()
    } catch (error) {
      this.clearBusyAction()
      notification.error({
        message: buildErrorMessage(error),
      })
    }
  }

  getImagePath = record => {
    const domain = this.state.status?.domain || 'goodrain.me'
    return `${domain}/${record.repository}:${record.tag}`
  }

  copyImagePath = async record => {
    const imagePath = this.getImagePath(record)
    return this.copyText(imagePath, intl.get('detail.copySuccess'))
  }

  copyText = async (value, successMessage) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(value)
      } else {
        const input = document.createElement('textarea')
        input.value = value
        document.body.appendChild(input)
        input.select()
        document.execCommand('copy')
        document.body.removeChild(input)
      }
      notification.success({ message: successMessage })
    } catch (error) {
      notification.error({ message: buildErrorMessage(error) })
    }
  }

  handleDownloadTask = async task => {
    this.setBusyAction(`download:${task.id}`)
    try {
      const response = await downloadExportTask(this.props.baseInfo, task.id)
      const blob = response?.data
      const downloadURL = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = downloadURL
      link.download = buildTaskDownloadFilename(response?.headers || {})
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(downloadURL)
      this.clearBusyAction()
    } catch (error) {
      this.clearBusyAction()
      notification.error({
        message: buildErrorMessage(error),
      })
    }
  }

  buildTaskSummary = task => {
    if (task.type === 'import') {
      return intl.get('import.taskItems', {
        completed: task.completedItems || 0,
        total: task.totalItems || 0,
      })
    }
    return intl.get('export.taskItems', {
      completed: task.completedItems || 0,
      total: task.totalItems || 0,
    })
  }

  getTaskList = taskType => {
    const tasks = taskType === 'import' ? this.state.importTasks : this.state.exportTasks
    return (tasks || []).map(task => ({ ...task, type: taskType })).sort((left, right) => {
      return new Date(right.updatedAt || 0).getTime() - new Date(left.updatedAt || 0).getTime()
    })
  }

  renderTaskList = taskType => {
    const tasks = this.getTaskList(taskType)
    if (!tasks.length) {
      return (
        <div className={styles.taskEmpty}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get(`tasks.empty.${taskType}`)} />
        </div>
      )
    }

    return (
      <div className={styles.taskList}>
        {tasks.map(task => {
          const isCompleted = task.status === 'completed'
          const isFailed = task.status === 'failed'
          const isRunning = task.status === 'running' || task.status === 'queued'
          const isExpanded = !!this.state.expandedImportTasks[task.id]
          const visibleEntries = task.type === 'import' && task.entries && task.entries.length
            ? (isExpanded ? task.entries : task.entries.slice(0, 5))
            : []

          return (
            <div key={task.id} className={styles.taskItem}>
              <div className={styles.taskMeta}>
                <div className={styles.taskMetaTop}>
                  <span className={styles.taskFilename}>{task.filename || intl.get('export.pendingFile')}</span>
                  <div className={styles.taskMetaTags}>
                    <Tag color={isCompleted ? 'success' : isFailed ? 'error' : 'processing'}>
                      {intl.get(`export.status.${task.status}`)}
                    </Tag>
                  </div>
                </div>
                <div className={styles.taskMetaBottom}>
                  <span>{this.buildTaskSummary(task)}</span>
                  <span>{intl.get('tasks.updatedAt')}: {formatTaskTime(task.updatedAt)}</span>
                  {task.error ? <span className={styles.taskError}>{task.error}</span> : null}
                </div>
                {task.type === 'import' && visibleEntries.length ? (
                  <div className={styles.taskEntryList}>
                    {visibleEntries.map((entry, index) => (
                      <div key={`${task.id}-${index}`} className={styles.taskEntryItem}>
                        <span className={styles.taskEntrySource}>{entry.source}</span>
                        <span className={styles.taskEntryArrow}>→</span>
                        <span className={styles.taskEntryTarget}>{entry.target}</span>
                        <Button
                          type="link"
                          size="small"
                          icon={<CopyOutlined />}
                          onClick={() => this.copyText(entry.target, intl.get('import.copyTargetSuccess'))}
                        >
                          {intl.get('import.copyTarget')}
                        </Button>
                        <Tag
                          color={
                            entry.status === 'completed'
                              ? 'success'
                              : entry.status === 'failed'
                                ? 'error'
                                : 'processing'
                          }
                        >
                          {intl.get(`export.status.${entry.status === 'completed' ? 'completed' : entry.status === 'failed' ? 'failed' : 'running'}`)}
                        </Tag>
                      </div>
                    ))}
                    {task.entries.length > 5 ? (
                      <div className={styles.taskEntryFooter}>
                        <span className={styles.taskEntryMore}>
                          {isExpanded
                            ? intl.get('import.entriesCollapse')
                            : intl.get('import.entriesMore', { count: task.entries.length - 5 })}
                        </span>
                        <Button type="link" size="small" onClick={() => this.toggleImportTaskEntries(task.id)}>
                          {isExpanded ? intl.get('import.entriesHideAction') : intl.get('import.entriesShowAction')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className={styles.taskProgress}>
                <Progress
                  percent={task.progress || 0}
                  size="small"
                  status={isFailed ? 'exception' : isCompleted ? 'success' : 'active'}
                  showInfo={false}
                />
              </div>

              <div className={styles.taskActions}>
                {isRunning ? (
                  <Button size="small" icon={<ClockCircleOutlined />} disabled>
                    {intl.get('export.running')}
                  </Button>
                ) : null}
                {isCompleted && task.type === 'export' ? (
                  <Button size="small" type="primary" icon={<ExportOutlined />} onClick={() => this.handleDownloadTask(task)}>
                    {intl.get('export.download')}
                  </Button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    )
  }

  renderTaskCenter() {
    const hasImportTasks = (this.state.importTasks || []).length > 0
    const hasExportTasks = (this.state.exportTasks || []).length > 0
    if (!hasImportTasks && !hasExportTasks) {
      return null
    }

    return (
      <Card className={styles.taskCard} bordered={false}>
        <div className={styles.taskHeader}>
          <div>
            <div className={styles.taskTitle}>{intl.get('tasks.title')}</div>
            <div className={styles.taskSubtitle}>{intl.get('tasks.subtitle')}</div>
          </div>
          <Button size="small" onClick={this.loadBackgroundTasks}>
            {intl.get('page.refresh')}
          </Button>
        </div>
        <Tabs
          activeKey={this.state.activeTaskTab}
          onChange={activeTaskTab => this.setState({ activeTaskTab })}
          items={[
            {
              key: 'import',
              label: (
                <span className={styles.taskTabLabel}>
                  {intl.get('tasks.tab.import')}
                  <Badge className={styles.taskTabBadge} count={(this.state.importTasks || []).length} size="small" />
                </span>
              ),
              children: this.renderTaskList('import'),
            },
            {
              key: 'export',
              label: (
                <span className={styles.taskTabLabel}>
                  {intl.get('tasks.tab.export')}
                  <Badge className={styles.taskTabBadge} count={(this.state.exportTasks || []).length} size="small" />
                </span>
              ),
              children: this.renderTaskList('export'),
            },
          ]}
        />
      </Card>
    )
  }

  renderHeader() {
    return (
      <div className={styles.pageHeader}>
        <div className={styles.pageHeaderMain}>
          <Title level={3}>{intl.get('page.title')}</Title>
          <Paragraph>{intl.get('page.subtitle')}</Paragraph>
        </div>
        <div className={styles.pageHeaderActions}>
          <Button icon={<ReloadOutlined />} onClick={() => this.loadData()}>
            {intl.get('page.refresh')}
          </Button>
          <Button type="primary" icon={<ImportOutlined />} onClick={this.openImportModal}>
            {intl.get('page.import')}
          </Button>
        </div>
      </div>
    )
  }

  renderStatusStrip() {
    const groups = this.getGroupedTableData()
    const { pagination, status } = this.state

    return (
      <Card className={styles.statusCard} bordered={false}>
        <div className={styles.statusRow}>
          <div className={styles.statusMeta}>
            <span className={styles.statusLabel}>{intl.get('status.title')}</span>
            <div className={styles.statusTags}>
              <Tag color={status?.enabled ? 'processing' : 'default'}>
                {status?.enabled ? intl.get('status.enabled') : intl.get('status.disabled')}
              </Tag>
              <Tag color={status?.reachable ? 'success' : 'error'}>
                {status?.reachable ? intl.get('status.reachable') : intl.get('status.unreachable')}
              </Tag>
            </div>
          </div>

          <div className={styles.statusMeta}>
            <span className={styles.statusLabel}>{intl.get('status.domain')}</span>
            <span className={styles.statusValue}>{status?.domain || '-'}</span>
          </div>

          <div className={styles.statusMeta}>
            <span className={styles.statusLabel}>{intl.get('status.username')}</span>
            <span className={styles.statusValue}>{status?.username || '-'}</span>
          </div>

          <div className={styles.statusMeta}>
            <span className={styles.statusLabel}>{intl.get('summary.repositories')}</span>
            <span className={styles.statusValue}>{new Set(groups.map(item => item.repository)).size}</span>
          </div>

          <div className={styles.statusMeta}>
            <span className={styles.statusLabel}>{intl.get('summary.total')}</span>
            <span className={styles.statusValue}>{pagination.total || 0}</span>
          </div>
        </div>

        {status?.error ? (
          <Alert
            className={styles.statusAlert}
            type={status.reachable ? 'info' : 'warning'}
            showIcon
            message={intl.get('status.error')}
            description={status.error}
          />
        ) : null}
      </Card>
    )
  }

  renderToolbar() {
    return (
      <Card className={styles.filterCard} bordered={false}>
        <div className={styles.filterRow}>
          <Input
            value={this.state.filters.repository}
            placeholder={intl.get('filters.repository.placeholder')}
            addonBefore={intl.get('filters.repository')}
            onChange={event => this.handleFilterChange('repository', event.target.value)}
          />
          <Input
            value={this.state.filters.tag}
            placeholder={intl.get('filters.tag.placeholder')}
            addonBefore={intl.get('filters.tag')}
            onChange={event => this.handleFilterChange('tag', event.target.value)}
          />
          <Button type="primary" icon={<SearchOutlined />} onClick={this.handleSearch}>
            {intl.get('filters.search')}
          </Button>
        </div>
      </Card>
    )
  }

  renderRepositoryCell = (value, record) => {
    return {
      children: (
        <div className={styles.repositoryCell}>
          <div className={styles.repositoryName}>{value}</div>
          <div className={styles.repositoryCount}>
            {record.repositoryCount} {intl.get('summary.tags')}
          </div>
        </div>
      ),
      props: {
        rowSpan: record.repositoryRowSpan,
      },
    }
  }

  renderMediaType = mediaType => {
    const preset = getMediaPreset(mediaType)
    return (
      <div className={styles.mediaTypeCell}>
        <Tag color={preset.color}>{preset.label}</Tag>
        <span className={styles.mediaTypeText}>{mediaType || '-'}</span>
      </div>
    )
  }

  renderTable() {
    const columns = [
      {
        title: intl.get('table.repository'),
        dataIndex: 'repository',
        key: 'repository',
        width: 240,
        render: this.renderRepositoryCell,
      },
      {
        title: intl.get('table.tag'),
        dataIndex: 'tag',
        key: 'tag',
        width: 170,
        render: value => <span className={styles.tagValue}>{value}</span>,
      },
      {
        title: intl.get('table.digest'),
        dataIndex: 'digest',
        key: 'digest',
        render: value => <code className={styles.digestText}>{truncateDigest(value)}</code>,
      },
      {
        title: intl.get('table.imagePath'),
        key: 'imagePath',
        width: 340,
        render: (_, record) => (
          <div className={styles.imagePathCell} title={this.getImagePath(record)}>
            <span className={styles.imagePathText}>{this.getImagePath(record)}</span>
          </div>
        ),
      },
      {
        title: intl.get('table.mediaType'),
        dataIndex: 'mediaType',
        key: 'mediaType',
        width: 320,
        render: this.renderMediaType,
      },
      {
        title: intl.get('table.actions'),
        key: 'actions',
        width: 260,
        render: (_, record) => (
          <div className={styles.actionGroup}>
            <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => this.handleViewDetail(record)}>
              {intl.get('actions.detail')}
            </Button>
            <Button type="link" size="small" icon={<TagsOutlined />} onClick={() => this.openRetagModal(record)}>
              {intl.get('actions.retag')}
            </Button>
            <Button type="link" size="small" icon={<ExportOutlined />} onClick={() => this.handleExport(record)}>
              {intl.get('actions.export')}
            </Button>
            <Button type="link" danger size="small" icon={<DeleteOutlined />} onClick={() => this.handleDelete(record)}>
              {intl.get('actions.delete')}
            </Button>
          </div>
        ),
      },
    ]

    return (
      <Card className={styles.tableCard} bordered={false}>
        <Table
          size="middle"
          rowKey="key"
          rowSelection={{
            selectedRowKeys: this.state.selectedRowKeys,
            onChange: this.handleRowSelectionChange,
          }}
          columns={columns}
          dataSource={this.getGroupedTableData()}
          pagination={{
            current: this.state.pagination.current,
            pageSize: this.state.pagination.pageSize,
            total: this.state.pagination.total,
            showSizeChanger: true,
            pageSizeOptions: ['20', '50', '100'],
          }}
          onChange={this.handleTableChange}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get('table.empty')} />,
          }}
        />
      </Card>
    )
  }

  render() {
    const {
      detailVisible,
      detailRecord,
      importFile,
      importProgress,
      importProgressStage,
      importPreview,
      importStep,
      importVisible,
      listError,
      loading,
      retagVisible,
      retagRecord,
      status,
      selectedRows,
    } = this.state

    return (
      <Spin spinning={loading} tip={intl.get('common.loading')}>
        <div className={styles.page}>
          {this.renderHeader()}
          {this.renderStatusStrip()}
          {this.renderToolbar()}
          {this.renderTaskCenter()}

          {listError ? (
            <Alert
              className={styles.listAlert}
              type="warning"
              showIcon
              message={intl.get('status.error')}
              description={listError}
            />
          ) : null}

          {selectedRows.length > 0 ? (
            <Card className={styles.batchCard} bordered={false}>
              <div className={styles.batchRow}>
                <span className={styles.batchText}>
                  {intl.get('export.batchSelected', { count: selectedRows.length })}
                </span>
                <Space size={8}>
                  <Button onClick={() => this.setState({ selectedRowKeys: [], selectedRows: [] })}>
                    {intl.get('common.cancel')}
                  </Button>
                  <Button type="primary" icon={<ExportOutlined />} loading={this.isBusy('batch-export')} onClick={this.handleBatchExport}>
                    {intl.get('export.batch')}
                  </Button>
                </Space>
              </div>
            </Card>
          ) : null}

          {this.renderTable()}

          <Modal
            open={detailVisible}
            title={intl.get('detail.title')}
            footer={[
              <Button key="close" onClick={() => this.setState({ detailVisible: false, detailRecord: null })}>
                {intl.get('detail.close')}
              </Button>,
            ]}
            onCancel={() => this.setState({ detailVisible: false, detailRecord: null })}
          >
            {detailRecord ? (
              <div className={styles.detailStack}>
                <Paragraph>
                  <Text strong>{intl.get('table.repository')}:</Text> {detailRecord.repository}
                </Paragraph>
                <Paragraph>
                  <Text strong>{intl.get('table.tag')}:</Text> {detailRecord.tag}
                </Paragraph>
                <Paragraph>
                  <Text strong>{intl.get('table.digest')}:</Text> {detailRecord.digest || '-'}
                </Paragraph>
                <Paragraph>
                  <Text strong>{intl.get('table.mediaType')}:</Text> {detailRecord.mediaType || '-'}
                </Paragraph>
                <Paragraph className={styles.imagePathDetailRow}>
                  <Text strong>{intl.get('detail.imagePath')}:</Text>
                  <span className={styles.imagePathDetail}>{this.getImagePath(detailRecord)}</span>
                  <Button
                    type="link"
                    size="small"
                    icon={<CopyOutlined />}
                    onClick={() => this.copyImagePath(detailRecord)}
                  >
                    {intl.get('detail.copy')}
                  </Button>
                </Paragraph>
                <Paragraph>
                  <Text strong>{intl.get('detail.size')}:</Text> {detailRecord.size || 0}
                </Paragraph>
              </div>
            ) : null}
          </Modal>

          <Modal
            open={retagVisible}
            title={intl.get('retag.title')}
            okText={intl.get('retag.submit')}
            cancelText={intl.get('common.cancel')}
            onOk={this.submitRetag}
            onCancel={() => this.setState({ retagVisible: false, retagRecord: null })}
            confirmLoading={this.isBusy('retag')}
          >
            {retagRecord ? (
              <div className={styles.modalStack}>
                <Input value={retagRecord.tag} addonBefore={intl.get('retag.source')} disabled />
                <Input
                  value={this.state.retagTargetTag}
                  addonBefore={intl.get('retag.target')}
                  placeholder={intl.get('retag.target.placeholder')}
                  onChange={event => this.setState({ retagTargetTag: event.target.value })}
                />
                <Checkbox
                  checked={this.state.deleteSourceAfterRetag}
                  onChange={event => this.setState({ deleteSourceAfterRetag: event.target.checked })}
                >
                  {intl.get('retag.deleteSource')}
                </Checkbox>
              </div>
            ) : null}
          </Modal>

          <Modal
            open={importVisible}
            title={intl.get('import.title')}
            okText={importStep === 'select' ? intl.get('import.parse') : intl.get('import.confirmSubmit')}
            cancelText={intl.get('common.cancel')}
            onOk={this.submitImport}
            onCancel={() =>
              this.setState({
                importVisible: false,
                importStep: 'select',
                importPreview: null,
                importFile: null,
                importProgress: 0,
                importProgressStage: '',
              })
            }
            okButtonProps={{
              disabled: status && !status.reachable,
              loading: this.isBusy(importStep === 'select' ? 'import-preview' : 'import-confirm'),
            }}
          >
            <div className={styles.modalStack}>
              {importStep === 'select' ? (
                <>
                  <Alert
                    type="info"
                    showIcon
                    message={intl.get('import.rewriteTitle')}
                    description={intl.get('import.rewriteDescription', {
                      domain: status?.domain || 'goodrain.me',
                    })}
                  />
                  <Upload
                    accept=".tar,.tar.gz,.tgz"
                    beforeUpload={file => {
                      this.setState({ importFile: file })
                      return false
                    }}
                    onRemove={() => this.setState({ importFile: null })}
                    fileList={importFile ? [importFile] : []}
                    maxCount={1}
                  >
                    <Button icon={<UploadOutlined />}>{intl.get('import.file')}</Button>
                  </Upload>
                  {this.isBusy('import-preview') || importProgress > 0 ? (
                    <div className={styles.importProgressBlock}>
                      <div className={styles.importProgressMeta}>
                        <span>{importProgressStage || intl.get('import.stage.uploading')}</span>
                        <span>{importProgress}%</span>
                      </div>
                      <Progress
                        percent={importProgress}
                        size="small"
                        status={this.isBusy('import-preview') ? 'active' : 'success'}
                        showInfo={false}
                      />
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <Alert
                    type="info"
                    showIcon
                    message={intl.get('import.previewTitle')}
                    description={intl.get('import.previewDescription', {
                      count: importPreview?.entries?.length || 0,
                    })}
                  />
                  <div className={styles.importPreviewSummary}>
                    <span>{intl.get('import.previewDomain', { domain: importPreview?.domain || status?.domain || 'goodrain.me' })}</span>
                    <span>{intl.get('import.taskItems', { completed: 0, total: importPreview?.entries?.length || 0 })}</span>
                  </div>
                  <div className={styles.importPreviewTableWrap}>
                    <Table
                      size="small"
                      pagination={false}
                      rowKey={(record, index) => `${importPreview?.id || 'preview'}-${index}`}
                      dataSource={importPreview?.entries || []}
                      columns={[
                        {
                          title: intl.get('import.preview.source'),
                          dataIndex: 'source',
                          key: 'source',
                          render: value => <span className={styles.importPreviewCode}>{value}</span>,
                        },
                        {
                          title: intl.get('import.preview.target'),
                          dataIndex: 'target',
                          key: 'target',
                          render: value => <span className={styles.importPreviewCodeStrong}>{value}</span>,
                        },
                      ]}
                      scroll={{ y: 260 }}
                    />
                  </div>
                </>
              )}
            </div>
          </Modal>
        </div>
      </Spin>
    )
  }
}
