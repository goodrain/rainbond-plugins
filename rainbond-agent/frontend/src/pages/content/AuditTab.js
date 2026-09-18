import React, { Component } from 'react'
import {
  Alert,
  Button,
  Collapse,
  DatePicker,
  Descriptions,
  Empty,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  notification,
} from 'antd'
import { EyeOutlined } from '@ant-design/icons'
import { getOperationRecordDetail, queryOperationRecords } from '../../api'
import { setRequestContext } from '../../utils/request'
import {
  formatTraceData,
  formatJson,
  normalizeOperationDetail,
  normalizeOperationRecord,
  renderApprovalSummary,
  renderApprovalStatus,
  renderOperationContent,
  renderOperationConversation,
  renderOperationStatus,
  renderRisk,
  renderSourceLabel,
  renderTraceEventLabel,
} from './helpers'
import styles from './index.less'

const { RangePicker } = DatePicker

const defaultFilters = {
  keyword: undefined,
  operationType: undefined,
  source: undefined,
  approvalMode: undefined,
  risk: undefined,
  timeRange: null,
}

const operationTypeOptions = [
  { label: '平台级操作', value: '平台级操作' },
  { label: '应用级操作', value: '应用级操作' },
  { label: '团队级操作', value: '团队级操作' },
  { label: '组件级操作', value: '组件级操作' },
]

const riskOptions = [
  { label: '无', value: 'none' },
  { label: '低', value: 'low' },
  { label: '中', value: 'medium' },
  { label: '高', value: 'high' },
]

const sourceOptions = [
  { label: '对话', value: 'chat' },
  { label: '飞书对话', value: 'feishu' },
  { label: '定时任务测试', value: 'scheduled_task_test' },
  { label: '定时任务执行', value: 'scheduled_task' },
  { label: 'RainSkills CLI', value: 'rainskills_cli' },
]

const approvalModeOptions = [
  { label: '手动审批', value: 'manual' },
  { label: '自动审批', value: 'auto' },
  { label: '对话审批', value: 'conversation' },
]

function normalizeTime(value) {
  if (!value) {
    return undefined
  }
  const normalized = value && typeof value.second === 'function' ? value.second(0) : value
  if (normalized && typeof normalized.toDate === 'function') {
    return normalized.toDate().toISOString()
  }
  if (normalized && typeof normalized.toISOString === 'function') {
    return normalized.toISOString()
  }
  return String(normalized)
}

function buildFilterParams(filters = defaultFilters) {
  const params = {}
  if (filters.keyword && filters.keyword.trim()) {
    params.q = filters.keyword.trim()
  }
  if (filters.operationType) {
    params.operation_type = filters.operationType
  }
  if (filters.source) {
    params.source = filters.source
  }
  if (filters.approvalMode) {
    params.approval_mode = filters.approvalMode
  }
  if (filters.risk) {
    params.risk = filters.risk
  }
  if (filters.timeRange && filters.timeRange.length === 2) {
    params.start_time = normalizeTime(filters.timeRange[0])
    params.end_time = normalizeTime(filters.timeRange[1])
  }
  return params
}

export default class AuditTab extends Component {
  state = {
    records: [],
    total: 0,
    page: 1,
    pageSize: 10,
    loading: false,
    detailLoading: false,
    detailVisible: false,
    selectedDetail: null,
    filters: { ...defaultFilters },
  }

  componentDidMount() {
    setRequestContext(this.props)
    this.fetchRecords()
  }

  componentDidUpdate(prevProps) {
    if (prevProps !== this.props) {
      setRequestContext(this.props)
    }
  }

  fetchRecords = (
    page = this.state.page,
    pageSize = this.state.pageSize,
    filters = this.state.filters
  ) => {
    this.setState({ loading: true })
    queryOperationRecords({
      page,
      page_size: pageSize,
      ...buildFilterParams(filters),
    })
      .then((response) => {
        const body = response.data || {}
        const list = Array.isArray(body.data) ? body.data : []
        const meta = body.meta || {}
        this.setState({
          records: list.map((item) => normalizeOperationRecord(item, this.props)),
          total: meta.total || list.length,
          page: meta.page || page,
          pageSize: meta.page_size || pageSize,
        })
      })
      .catch((error) => {
        const message = error?.response?.data?.error?.message || error.message || '操作记录加载失败'
        notification.error({
          message: '操作记录加载失败',
          description: message,
        })
      })
      .finally(() => {
        this.setState({ loading: false })
      })
  }

  updateFilter = (field, value) => {
    this.setState((prevState) => ({
      filters: {
        ...prevState.filters,
        [field]: value,
      },
    }))
  }

  searchRecords = () => {
    this.fetchRecords(1, this.state.pageSize)
  }

  resetFilters = () => {
    const filters = { ...defaultFilters }
    this.setState({ filters }, () => {
      this.fetchRecords(1, this.state.pageSize, filters)
    })
  }

  openDetail = (record) => {
    this.setState({
      detailVisible: true,
      detailLoading: true,
      selectedDetail: null,
    })
    getOperationRecordDetail(record.operationId)
      .then((response) => {
        this.setState({
          selectedDetail: normalizeOperationDetail(response.data),
        })
      })
      .catch((error) => {
        const message = error?.response?.data?.error?.message || error.message || '详情加载失败'
        notification.error({
          message: '详情加载失败',
          description: message,
        })
      })
      .finally(() => {
        this.setState({ detailLoading: false })
      })
  }

  closeDetail = () => {
    this.setState({
      detailVisible: false,
      selectedDetail: null,
    })
  }

  navigateTo = (path) => {
    const { dispatch } = this.props
    if (!path) {
      return
    }
    if (typeof dispatch === 'function') {
      dispatch({
        type: '@@router/CALL_HISTORY_METHOD',
        payload: {
          method: 'push',
          args: [path],
        },
      })
      return
    }
    if (window && window.location) {
      window.location.hash = path
    }
  }

  renderContextView = (selectedDetail) => {
    const contextView = Array.isArray(selectedDetail.context_view) ? selectedDetail.context_view : []
    if (!contextView.length) {
      const context = selectedDetail.context || {}
      return Object.keys(context).length ? (
        <pre className={styles.jsonBlock}>{formatJson(context)}</pre>
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无上下文信息" />
      )
    }
    return (
      <div className={styles.contextGroups}>
        {contextView.map((group) => (
          <div className={styles.contextGroup} key={group.title}>
            <div className={styles.contextGroupTitle}>{group.title}</div>
            <Descriptions column={2} size="small" bordered>
              {(group.items || []).map((item) => (
                <Descriptions.Item label={item.label} key={`${group.title}-${item.key}`}>
                  {item.value || '-'}
                </Descriptions.Item>
              ))}
            </Descriptions>
          </div>
        ))}
      </div>
    )
  }

  renderExecutionInfo = (selectedDetail) => {
    const skills = selectedDetail.skills || []
    const toolCalls = selectedDetail.tool_calls || []
    const skillNames = skills
      .map((item) => item.name || item.skill_id)
      .filter(Boolean)
      .join('、')
    return (
      <div className={styles.executionInfo}>
        <Alert
          className={styles.executionSkillAlert}
          message={skills.length ? `已使用 Skills：${skillNames}` : '本次执行未记录 Skills 信息'}
          type={skills.length ? 'info' : 'warning'}
          showIcon
        />
        {selectedDetail.confirmation ? (
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="CLI 确认">
              {selectedDetail.confirmation.type === 'rainskills_cli'
                ? 'RainSkills CLI 本地确认'
                : selectedDetail.confirmation.type || '-'}
            </Descriptions.Item>
          </Descriptions>
        ) : null}
        {skills.map((skill, index) => {
          const skillKey = `${skill.skill_id || 'skill'}-${skill.content_sha256 || index}`
          const hasContent = skill.content_available !== false && Boolean(skill.content)
          return (
            <div className={styles.skillAuditCard} key={skillKey}>
              <Descriptions column={2} size="small" bordered title={skill.name || skill.skill_id}>
                <Descriptions.Item label="Leaf Skill">{skill.skill_id || '-'}</Descriptions.Item>
                <Descriptions.Item label="Root Skill">
                  {skill.root_skill_id || skill.skill_id || '-'}
                </Descriptions.Item>
                <Descriptions.Item label="Profile">{skill.profile || '-'}</Descriptions.Item>
                <Descriptions.Item label="包版本">
                  {skill.package_version || '-'}
                </Descriptions.Item>
                <Descriptions.Item label="源码版本">
                  {skill.source_revision || '-'}
                </Descriptions.Item>
                <Descriptions.Item label="来源">{skill.provenance || '-'}</Descriptions.Item>
                <Descriptions.Item label="内容摘要" span={2}>
                  <span className={styles.digestText}>{skill.content_sha256 || '-'}</span>
                </Descriptions.Item>
                <Descriptions.Item label="包摘要" span={2}>
                  <span className={styles.digestText}>{skill.bundle_sha256 || '-'}</span>
                </Descriptions.Item>
              </Descriptions>
              {hasContent ? (
                <Collapse className={styles.skillContentCollapse} ghost>
                  <Collapse.Panel header="查看 Skill 正文" key="content">
                    <pre className={styles.skillContentBlock}>{skill.content}</pre>
                  </Collapse.Panel>
                </Collapse>
              ) : (
                <Alert
                  className={styles.skillContentUnavailable}
                  message="Skill 正文不可用"
                  description="审计记录仍保留 Skill 标识、版本和摘要，可据此核对执行版本。"
                  type="warning"
                  showIcon
                />
              )}
            </div>
          )
        })}
        {toolCalls.length ? (
          <Table
            className={styles.toolCallsTable}
            rowKey={(row) => row.trace_id}
            tableLayout="fixed"
            columns={[
              { title: '序号', dataIndex: 'sequence', key: 'sequence', width: 72 },
              {
                title: '阶段',
                dataIndex: 'event_type',
                key: 'event_type',
                width: 92,
                render: renderTraceEventLabel,
              },
              {
                title: 'MCP 工具',
                dataIndex: 'tool_name',
                key: 'tool_name',
                width: 210,
                render: (value) => <span className={styles.toolNameText}>{value || '-'}</span>,
              },
              { title: '风险级别', dataIndex: 'risk', key: 'risk', width: 100, render: renderRisk },
              {
                title: '审批状态',
                dataIndex: 'approval_status',
                key: 'approval_status',
                width: 120,
                render: renderApprovalStatus,
              },
              {
                title: '入参 / 执行结果',
                key: 'trace_data',
                render: (_, row) => (
                  <pre className={styles.traceDataBlock}>{formatTraceData(row)}</pre>
                ),
              },
            ]}
            dataSource={toolCalls}
            pagination={false}
            size="small"
            scroll={{ x: 900 }}
          />
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无 MCP 调用" />
        )}
      </div>
    )
  }

  renderDetail = () => {
    const { selectedDetail } = this.state
    if (!selectedDetail) {
      return null
    }
    const operation = selectedDetail.operation || {}

    return (
      <Tabs
        items={[
          {
            key: 'base',
            label: '触发信息',
            children: (
              <Descriptions column={1} size="small" bordered>
                <Descriptions.Item label="用户">{operation.user || '-'}</Descriptions.Item>
                <Descriptions.Item label="对话信息">
                  {renderOperationConversation(operation)}
                </Descriptions.Item>
                <Descriptions.Item label="触发方式">{renderSourceLabel(operation.source)}</Descriptions.Item>
                <Descriptions.Item label="审批方式">
                  {renderApprovalSummary(operation.approval_summary, operation)}
                </Descriptions.Item>
                <Descriptions.Item label="状态">{renderOperationStatus(operation.status)}</Descriptions.Item>
                <Descriptions.Item label="风险">{renderRisk(operation.risk)}</Descriptions.Item>
                <Descriptions.Item label="操作内容">{operation.operation_content || '-'}</Descriptions.Item>
              </Descriptions>
            ),
          },
          {
            key: 'context',
            label: '上下文',
            children: this.renderContextView(selectedDetail),
          },
          {
            key: 'execution',
            label: '执行信息',
            children: this.renderExecutionInfo(selectedDetail),
          },
        ]}
      />
    )
  }

  render() {
    const {
      records,
      total,
      page,
      pageSize,
      loading,
      detailVisible,
      detailLoading,
      filters,
    } = this.state
    const columns = [
      {
        title: '操作用户',
        dataIndex: 'user',
        key: 'user',
        width: 140,
        fixed: 'left',
      },
      {
        title: '操作类型',
        dataIndex: 'operationType',
        key: 'operationType',
        width: 130,
      },
      {
        title: '操作内容',
        dataIndex: 'operationContent',
        key: 'operationContent',
        width: 380,
        render: (_, record) => renderOperationContent(record, this.navigateTo),
      },
      {
        title: '审批方式',
        dataIndex: 'approvalSummary',
        key: 'approvalSummary',
        width: 190,
        render: (summary, record) => renderApprovalSummary(summary, record),
      },
      {
        title: '触发方式',
        dataIndex: 'source',
        key: 'source',
        width: 140,
        render: renderSourceLabel,
      },
      {
        title: '操作时间',
        dataIndex: 'operationTime',
        key: 'operationTime',
        width: 180,
      },
      {
        title: '风险',
        dataIndex: 'risk',
        key: 'risk',
        width: 100,
        render: renderRisk,
      },
      {
        title: '操作',
        key: 'action',
        width: 110,
        fixed: 'right',
        align: 'center',
        render: (_, record) => (
          <Button type="link" icon={<EyeOutlined />} onClick={() => this.openDetail(record)}>
            详情
          </Button>
        ),
      },
    ]

    return (
      <div className={styles.tabBody}>
        <div className={styles.auditFilterBar}>
          <div className={styles.auditFilterFields}>
            <Input
              allowClear
              className={styles.auditFilterKeyword}
              placeholder="按关键词搜索操作内容"
              value={filters.keyword}
              onChange={(event) => this.updateFilter('keyword', event.target.value)}
              onPressEnter={this.searchRecords}
            />
            <Select
              allowClear
              className={styles.auditFilterType}
              options={operationTypeOptions}
              placeholder="按类型搜索"
              value={filters.operationType}
              onChange={(value) => this.updateFilter('operationType', value)}
            />
            <Select
              allowClear
              className={styles.auditFilterSource}
              options={sourceOptions}
              placeholder="按触发方式搜索"
              value={filters.source}
              onChange={(value) => this.updateFilter('source', value)}
            />
            <Select
              allowClear
              className={styles.auditFilterApproval}
              options={approvalModeOptions}
              placeholder="按审批方式搜索"
              value={filters.approvalMode}
              onChange={(value) => this.updateFilter('approvalMode', value)}
            />
            <RangePicker
              allowClear
              className={styles.auditFilterTime}
              format="YYYY-MM-DD HH:mm"
              placeholder={['开始时间', '结束时间']}
              showTime={{ format: 'HH:mm' }}
              value={filters.timeRange}
              onChange={(value) => this.updateFilter('timeRange', value)}
            />
            <Select
              allowClear
              className={styles.auditFilterRisk}
              options={riskOptions}
              placeholder="按风险搜索"
              value={filters.risk}
              onChange={(value) => this.updateFilter('risk', value)}
            />
          </div>
          <Space className={styles.auditFilterActions}>
            <Button type="primary" onClick={this.searchRecords}>
              搜索
            </Button>
            <Button onClick={this.resetFilters}>重置</Button>
          </Space>
        </div>
        <Table
          className={styles.auditTable}
          rowKey="id"
          columns={columns}
          dataSource={records}
          loading={loading}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            showQuickJumper: true,
            pageSizeOptions: ['10', '20', '50', '100'],
            showTotal: (totalCount, range) =>
              `共 ${totalCount} 条，当前 ${range[0]}-${range[1]} 条`,
            onChange: (nextPage, nextPageSize) => {
              this.fetchRecords(nextPageSize !== pageSize ? 1 : nextPage, nextPageSize)
            },
          }}
          size="middle"
          scroll={{ x: 1390 }}
        />
        <Modal
          title="智能体操作详情"
          open={detailVisible}
          width={960}
          className={styles.detailModal}
          footer={null}
          destroyOnClose
          onCancel={this.closeDetail}
        >
          <Spin spinning={detailLoading}>{this.renderDetail()}</Spin>
        </Modal>
      </div>
    )
  }
}
