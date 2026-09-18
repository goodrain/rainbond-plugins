import React, { Component } from 'react'
import {
  Drawer,
  Empty,
  Input,
  Progress,
  Select,
  Table,
  Tag,
  Tooltip
} from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { getUsageColor } from '../utils'
import styles from '../index.less'

const initialFilterState = {
  allocationSearch: '',
  allocationTeam: 'all',
  allocationPage: 1,
  allocationPageSize: 10
}

const getPercent = (value, total) =>
  total ? Math.min(Math.round((value / total) * 100), 100) : 0

const getTeamIdentity = (allocation) =>
  allocation.tenantId || allocation.teamName || ''

export default class GpuAllocationDrawer extends Component {
  state = initialFilterState

  componentDidUpdate(prevProps) {
    const { open, selectedGpu } = this.props
    if ((!prevProps.open && open) || prevProps.selectedGpu !== selectedGpu) {
      this.setState(initialFilterState)
    }
  }

  handleSearch = (event) => {
    this.setState({
      allocationSearch: event.target.value,
      allocationPage: 1
    })
  }

  handleTeamChange = (value) => {
    this.setState({
      allocationTeam: value,
      allocationPage: 1
    })
  }

  getFilteredAllocations = (allocations) => {
    const { allocationSearch, allocationTeam } = this.state
    const keyword = allocationSearch.trim().toLowerCase()

    return allocations.filter((allocation) => {
      const matchesTeam =
        allocationTeam === 'all' ||
        getTeamIdentity(allocation) === allocationTeam
      const searchValues = [
        allocation.podName,
        allocation.teamAlias,
        allocation.teamName,
        allocation.applicationName,
        allocation.componentName,
        allocation.instanceName,
        allocation.namespace,
        allocation.workloadName,
        allocation.containerName
      ]
      const matchesKeyword =
        !keyword ||
        searchValues.some((value) =>
          (value || '').toLowerCase().includes(keyword)
        )

      return matchesTeam && matchesKeyword
    })
  }

  getColumns = () => [
    {
      title: '组件名称',
      key: 'component',
      width: 210,
      render: (_, allocation) => {
        const isExternal = allocation.source === 'yaml'

        return (
          <div className={styles.componentCell}>
            <span className={styles.componentName}>
              {isExternal ? allocation.podName : allocation.componentName}
            </span>
            {isExternal && <Tag>未知</Tag>}
          </div>
        )
      }
    },
    {
      title: '应用 / 团队',
      key: 'ownership',
      width: 190,
      render: (_, allocation) => {
        const isExternal = allocation.source === 'yaml'
        const applicationName = isExternal
          ? '-'
          : allocation.applicationName || '-'
        const teamName = isExternal
          ? allocation.namespace || '-'
          : allocation.teamAlias || '-'

        return (
          <span className={styles.ownershipCell}>
            {applicationName} / {teamName}
          </span>
        )
      }
    },
    {
      title: (
        <Tooltip title="数值格式：占用显存 / 分配显存">
          <span>显存</span>
        </Tooltip>
      ),
      key: 'memory',
      width: 260,
      render: (_, allocation) => {
        const percent = getPercent(
          allocation.memoryUsed,
          allocation.memoryAllocated
        )

        return (
          <div className={styles.allocationUsage}>
            <span>
              {allocation.memoryUsed} / {allocation.memoryAllocated} GB
            </span>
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
    }
  ]

  render() {
    const { open, selectedGpu, onClose } = this.props
    const {
      allocationSearch,
      allocationTeam,
      allocationPage,
      allocationPageSize
    } = this.state
    const card = selectedGpu?.card
    const allocations = card?.allocations || []
    const componentCount = new Set(
      allocations.map((allocation) =>
        allocation.source === 'yaml'
          ? `${allocation.namespace}/${allocation.podName}`
          : allocation.serviceId || allocation.componentName
      )
    ).size
    const filteredAllocations = this.getFilteredAllocations(allocations)
    const teamOptions = Array.from(
      new Map(
        allocations
          .filter(
            (allocation) =>
              allocation.source === 'platform' && getTeamIdentity(allocation)
          )
          .map((allocation) => [
            getTeamIdentity(allocation),
            allocation.teamAlias || allocation.teamName
          ])
      )
    )

    return (
      <Drawer
        width={760}
        open={open}
        onClose={onClose}
        destroyOnClose
        title={
          card && (
            <div>
              <div className={styles.drawerTitleRow}>
                <span className={styles.drawerTitle}>
                  GPU #{card.id} · 分配明细
                </span>
              </div>
            </div>
          )
        }
      >
        {card && (
          <>
            <div className={styles.drawerStats}>
              <div className={styles.drawerStatItem}>
                <span>已分配显存</span>
                <strong>
                  {card.memoryAllocated} / {card.memory} GB
                </strong>
              </div>
              <div className={styles.drawerStatItem}>
                <span>实际占用显存</span>
                <strong>
                  {card.memoryUsed} / {card.memory} GB
                </strong>
              </div>
              <div className={styles.drawerStatItem}>
                <span>组件</span>
                <strong>{componentCount}</strong>
              </div>
            </div>

            <div className={styles.drawerFilters}>
              <Input
                allowClear
                value={allocationSearch}
                prefix={<SearchOutlined />}
                placeholder="搜索组件或应用"
                onChange={this.handleSearch}
              />
              <Select
                value={allocationTeam}
                onChange={this.handleTeamChange}
                className={styles.teamSelect}
              >
                <Select.Option value="all">全部团队</Select.Option>
                {teamOptions.map(([teamIdentity, teamAlias]) => (
                  <Select.Option key={teamIdentity} value={teamIdentity}>
                    {teamAlias}
                  </Select.Option>
                ))}
              </Select>
            </div>

            <Table
              className={styles.allocationTable}
              columns={this.getColumns()}
              dataSource={filteredAllocations}
              rowKey="id"
              size="small"
              scroll={{ x: 660 }}
              locale={{
                emptyText: <Empty description="暂无匹配的分配记录" />
              }}
              pagination={
                filteredAllocations.length > 0
                  ? {
                      current: allocationPage,
                      pageSize: allocationPageSize,
                      total: filteredAllocations.length,
                      showSizeChanger: false,
                      showTotal: (total) => `共 ${total} 条`,
                      onChange: (page) =>
                        this.setState({ allocationPage: page })
                    }
                  : false
              }
            />
          </>
        )}
      </Drawer>
    )
  }
}
