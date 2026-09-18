import React, { Component } from 'react'
import { Empty, Input, Progress, Select, Table, Tag, Tooltip } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { aggregateComponentGpuUsage, getUsageColor } from '../utils'
import styles from '../index.less'

const getPercent = (value, total) =>
  total ? Math.min(Math.round((value / total) * 100), 100) : 0

const getTeamIdentity = (component) =>
  component.tenantId || component.teamName || ''

const getColumns = () => [
  {
    title: '组件名称',
    dataIndex: 'componentName',
    key: 'componentName',
    width: 240,
    render: (componentName, record) => (
      <div className={styles.componentCell}>
        <span className={styles.componentName}>{componentName}</span>
        {record.source === 'yaml' && <Tag>未知</Tag>}
      </div>
    )
  },
  {
    title: '应用 / 团队',
    key: 'ownership',
    width: 220,
    render: (_, record) => (
      <span className={styles.ownershipCell}>
        {record.applicationName} / {record.teamAlias}
      </span>
    )
  },
  {
    title: (
      <Tooltip title="数值格式：占用显存 / 分配显存">
        <span>显存</span>
      </Tooltip>
    ),
    key: 'memory',
    width: 280,
    sorter: (left, right) => left.memoryUsed - right.memoryUsed,
    defaultSortOrder: 'descend',
    render: (_, record) => {
      const percent = getPercent(record.memoryUsed, record.memoryAllocated)

      return (
        <div className={styles.componentMemoryUsage}>
          <strong>
            {record.memoryUsed} / {record.memoryAllocated} GB
          </strong>
          <Progress
            percent={percent}
            size="small"
            status="normal"
            strokeColor={getUsageColor(percent)}
            format={(value) => `${value}%`}
          />
        </div>
      )
    }
  },
  {
    title: 'GPU 卡',
    key: 'gpuCount',
    width: 100,
    render: (_, record) => (
      <span className={styles.gpuCount}>{record.gpuCount} 张</span>
    )
  }
]

export default class GpuComponentList extends Component {
  state = {
    search: '',
    team: 'all',
    currentPage: 1,
    pageSize: 10
  }

  handleSearch = (event) => {
    this.setState({ search: event.target.value, currentPage: 1 })
  }

  handleTeamChange = (team) => {
    this.setState({ team, currentPage: 1 })
  }

  handlePageChange = (currentPage, pageSize) => {
    this.setState({ currentPage, pageSize })
  }

  handlePageSizeChange = (_, pageSize) => {
    this.setState({ currentPage: 1, pageSize })
  }

  getFilteredComponents = (components) => {
    const { search, team } = this.state
    const keyword = search.trim().toLowerCase()

    return components.filter((component) => {
      const matchesTeam =
        team === 'all' || getTeamIdentity(component) === team
      const matchesKeyword =
        !keyword ||
        [
          component.componentName,
          component.applicationName,
          component.teamAlias
        ].some((value) => (value || '').toLowerCase().includes(keyword))

      return matchesTeam && matchesKeyword
    })
  }

  render() {
    const { nodes } = this.props
    const { search, team, currentPage, pageSize } = this.state
    const components = aggregateComponentGpuUsage(nodes)
    const filteredComponents = this.getFilteredComponents(components)
    const teamOptions = Array.from(
      new Map(
        components
          .filter(
            (component) =>
              component.source === 'platform' && getTeamIdentity(component)
          )
          .map((component) => [
            getTeamIdentity(component),
            component.teamAlias || component.teamName
          ])
      )
    )

    return (
      <div className={styles.componentView}>
        <div className={styles.componentToolbar}>
          <div className={styles.componentFilters}>
            <Input
              allowClear
              value={search}
              prefix={<SearchOutlined />}
              placeholder="搜索组件或应用"
              onChange={this.handleSearch}
            />
            <Select
              value={team}
              className={styles.componentTeamSelect}
              onChange={this.handleTeamChange}
            >
              <Select.Option value="all">全部团队</Select.Option>
              {teamOptions.map(([teamIdentity, teamAlias]) => (
                <Select.Option key={teamIdentity} value={teamIdentity}>
                  {teamAlias}
                </Select.Option>
              ))}
            </Select>
          </div>
        </div>

        <Table
          className={styles.componentTable}
          columns={getColumns()}
          dataSource={filteredComponents}
          rowKey="id"
          size="middle"
          scroll={{ x: 880 }}
          locale={{
            emptyText: <Empty description="暂无匹配的组件" />
          }}
          pagination={
            filteredComponents.length > 0
              ? {
                  current: currentPage,
                  pageSize,
                  total: filteredComponents.length,
                  showSizeChanger: true,
                  pageSizeOptions: ['10', '20'],
                  showTotal: (total) => `共 ${total} 个组件`,
                  onChange: this.handlePageChange,
                  onShowSizeChange: this.handlePageSizeChange
                }
              : false
          }
        />
      </div>
    )
  }
}
