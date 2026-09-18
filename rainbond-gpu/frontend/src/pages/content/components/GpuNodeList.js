import React from 'react'
import { Button, Collapse, Empty, Pagination, Progress, Table, Tag } from 'antd'
import { getGpuVendorIcon } from '@/utils/global'
import { getUsageColor } from '../utils'
import styles from '../index.less'

const { Panel } = Collapse

const VendorIcon = ({ vendor, size = 20 }) => {
  const svgString = getGpuVendorIcon(vendor, { width: size, height: size })

  return (
    <span
      dangerouslySetInnerHTML={{ __html: svgString }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        verticalAlign: 'middle'
      }}
    />
  )
}

const getNodeStats = (node) => ({
  totalCards: node.totalGpus || node.gpuCards.length,
  totalMemory: node.totalMemory || 0,
  usedMemory: node.usedMemory || 0,
  allocatedMemory: node.allocatedMemory || 0
})

const renderStatusTag = (status) => {
  const statusMap = {
    running: { color: 'success', text: '运行中' },
    error: { color: 'error', text: '异常' },
    warning: { color: 'warning', text: '告警' }
  }
  const config = statusMap[status] || { color: 'default', text: '未知' }

  return <Tag color={config.color}>{config.text}</Tag>
}

const getPercent = (value, total) =>
  total ? Math.min(Math.round((value / total) * 100), 100) : 0

const renderProgressMetric = (value, total) => (
  <div className={styles.tableProgress}>
    <strong>
      {value} / {total} GB
    </strong>
    <Progress
      percent={getPercent(value, total)}
      size="small"
      status="normal"
      strokeColor={getUsageColor(getPercent(value, total))}
      format={(percent) => `${percent}%`}
    />
  </div>
)

const getColumns = (node, onOpenAllocation) => [
  {
    title: 'GPU 卡',
    key: 'gpu_card',
    width: 110,
    fixed: 'left',
    render: (_, card) => (
      <Tag color="default" className={styles.gpuIndex}>
        GPU #{card.id}
      </Tag>
    )
  },
  {
    title: '型号',
    key: 'model',
    width: 210,
    render: (_, card) => (
      <div className={styles.modelCell}>
        <div className={styles.modelName}>
          <VendorIcon vendor={card.vendor} size={18} />
          <span>{card.model}</span>
        </div>
      </div>
    )
  },
  {
    title: 'vGPU 显存分配',
    key: 'memory_allocated',
    width: 165,
    render: (_, card) => renderProgressMetric(card.memoryAllocated, card.memory)
  },
  {
    title: '物理显存占用',
    key: 'memory_used',
    width: 165,
    render: (_, card) => renderProgressMetric(card.memoryUsed, card.memory)
  },
  {
    title: '状态',
    key: 'status',
    width: 80,
    render: (_, card) =>
      card.xidErrors > 0 ? (
        <Tag color="error">异常</Tag>
      ) : (
        <Tag color="success">正常</Tag>
      )
  },
  {
    title: '操作',
    key: 'action',
    width: 90,
    fixed: 'right',
    render: (_, card) => (
      <Button
        type="link"
        className={styles.detailButton}
        onClick={(event) => {
          event.stopPropagation()
          onOpenAllocation(node, card)
        }}
      >
        详情
      </Button>
    )
  }
]

const GpuNodeList = ({
  nodes,
  currentPage,
  pageSize,
  onPageChange,
  onOpenAllocation
}) => {
  const startIndex = (currentPage - 1) * pageSize
  const currentNodes = nodes.slice(startIndex, startIndex + pageSize)

  return (
    <>
      {nodes.length === 0 ? (
        <div className={styles.emptyState}>
          <Empty description="暂无节点数据" />
        </div>
      ) : (
        <Collapse
          className={styles.nodeCollapse}
          bordered={false}
          defaultActiveKey={currentNodes.map((node) => node.id)}
        >
          {currentNodes.map((node) => {
            const stats = getNodeStats(node)

            return (
              <Panel
                key={node.id}
                header={
                  <div className={styles.panelHeader}>
                    <div className={styles.panelHeaderLeft}>
                      <div className={styles.nodeName}>
                        <span>{node.name}</span>
                        {node.gpuModel && (
                          <span className={styles.nodeModel}>
                            {stats.totalCards} × {node.gpuModel}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className={styles.panelHeaderRight}>
                      <div className={styles.headerMetric}>
                        <span className={styles.metricLabel}>GPU 卡</span>
                        <span className={styles.metricValue}>
                          {node.gpuCards.length} / {stats.totalCards}
                        </span>
                      </div>
                      <div className={styles.headerMetric}>
                        <span className={styles.metricLabel}>vGPU 显存分配</span>
                        <span className={styles.metricValue}>
                          {stats.allocatedMemory} / {stats.totalMemory} GB
                        </span>
                      </div>
                      <div className={styles.headerMetric}>
                        <span className={styles.metricLabel}>物理显存占用</span>
                        <span className={styles.metricValue}>
                          {stats.usedMemory} / {stats.totalMemory} GB
                        </span>
                      </div>
                      <div className={styles.headerMetric}>
                        {renderStatusTag(node.status)}
                      </div>
                    </div>
                  </div>
                }
              >
                <div className={styles.panelContent}>
                  <Table
                    dataSource={node.gpuCards}
                    rowKey="id"
                    pagination={false}
                    size="middle"
                    scroll={{ x: 'max-content' }}
                    rowClassName={styles.gpuRow}
                    onRow={(card) => ({
                      onClick: () => onOpenAllocation(node, card)
                    })}
                    columns={getColumns(node, onOpenAllocation)}
                  />
                </div>
              </Panel>
            )
          })}
        </Collapse>
      )}

      {nodes.length > pageSize && (
        <div className={styles.paginationWrapper}>
          <Pagination
            current={currentPage}
            pageSize={pageSize}
            total={nodes.length}
            onChange={onPageChange}
            showSizeChanger={false}
            showTotal={(total) => `共 ${total} 个节点`}
          />
        </div>
      )}
    </>
  )
}

export default GpuNodeList
