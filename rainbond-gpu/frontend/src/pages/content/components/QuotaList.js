import React from 'react'
import { Button, Table, Tag } from 'antd'
import { SettingOutlined } from '@ant-design/icons'
import styles from '../index.less'

const renderQuotaValues = (quotas, renderValue) => {
  const entries = Object.entries(quotas || {})
  if (entries.length === 0) {
    return <span style={{ color: '#8c8c8c' }}>-</span>
  }

  return entries.map(([resourceName, quota], index) => (
    <div
      key={resourceName}
      style={{ marginBottom: index < entries.length - 1 ? 8 : 0 }}
    >
      {renderValue(resourceName, quota)}
    </div>
  ))
}

const getColumns = (teamList, onOpenQuota) => [
  {
    title: '团队名称',
    dataIndex: 'namespace',
    key: 'namespace',
    width: 180,
    render: (namespace, record) => {
      const team = teamList?.find((item) => item.namespace === namespace)

      return (
        <span>
          {team?.team_alias || namespace}
          {record.id === 0 && (
            <Tag color="default" style={{ marginLeft: 8 }}>
              未配置
            </Tag>
          )}
        </span>
      )
    }
  },
  {
    title: 'GPU类型',
    key: 'gpu_type',
    width: 180,
    render: (_, record) =>
      renderQuotaValues(record.quotas, (resourceName) => resourceName)
  },
  {
    title: '显存限制 (GB)',
    key: 'memory_limit',
    width: 150,
    render: (_, record) =>
      renderQuotaValues(record.quotas, (_, quota) =>
        quota.memory_limit === 0 ? '∞' : Math.round(quota.memory_limit / 1024)
      )
  },
  {
    title: '已分配显存 (GB)',
    key: 'memory_allocated',
    width: 150,
    render: (_, record) =>
      renderQuotaValues(record.quotas, (_, quota) =>
        Math.round((quota.memory_allocated || 0) / 1024)
      )
  },
  {
    title: '描述',
    dataIndex: 'description',
    key: 'description',
    width: 200,
    ellipsis: true,
    render: (description, record) =>
      record.id === 0 ? (
        <span style={{ color: '#8c8c8c' }}>-</span>
      ) : (
        description || '-'
      )
  },
  {
    title: '启用',
    dataIndex: 'enabled',
    key: 'enabled',
    width: 80,
    render: (enabled, record) => {
      if (record.id === 0) return <Tag color="default">未配置</Tag>
      return enabled ? <Tag color="success">开启</Tag> : <Tag>关闭</Tag>
    }
  },
  {
    title: '操作',
    key: 'action',
    width: 80,
    fixed: 'right',
    render: (_, record) => (
      <Button
        type="link"
        size="small"
        icon={<SettingOutlined />}
        onClick={() => onOpenQuota(record)}
      >
        {record.id === 0 ? '创建' : '设置'}
      </Button>
    )
  }
]

const QuotaList = ({ quotaUsages, quotaLoading, teamList, onOpenQuota }) => (
  <>
    <div className={styles.sectionHeader}>
      <div className={styles.sectionStats}>
        <span className={styles.statItem}>
          团队总数: <strong>{quotaUsages.length}</strong>
        </span>
        <span className={styles.statItem}>
          已配置:{' '}
          <strong style={{ color: '#52c41a' }}>
            {quotaUsages.filter((quota) => quota.id !== 0).length}
          </strong>
        </span>
        <span className={styles.statItem}>
          未配置:{' '}
          <strong style={{ color: '#faad14' }}>
            {quotaUsages.filter((quota) => quota.id === 0).length}
          </strong>
        </span>
        <span className={styles.statItem}>
          已启用:{' '}
          <strong style={{ color: '#1890ff' }}>
            {
              quotaUsages.filter((quota) => quota.enabled && quota.id !== 0)
                .length
            }
          </strong>
        </span>
      </div>
    </div>

    <Table
      columns={getColumns(teamList, onOpenQuota)}
      dataSource={quotaUsages}
      rowKey={(record) => record.namespace || record.id}
      loading={quotaLoading}
      pagination={{
        defaultPageSize: 10,
        showSizeChanger: true,
        pageSizeOptions: ['10', '20'],
        showTotal: (total) => `共 ${total} 条记录`
      }}
      scroll={{ x: 'max-content' }}
      size="middle"
      bordered
    />
  </>
)

export default QuotaList
