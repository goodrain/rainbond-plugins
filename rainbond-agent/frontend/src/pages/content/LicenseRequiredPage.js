import React from 'react'
import { Alert, Button, Result, Space, Typography } from 'antd'
import { ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { licenseReasonText } from './license'
import styles from './LicenseRequiredPage.less'

const { Paragraph, Text } = Typography

const FEATURE_COPY = {
  kubernetes: '统一管理多集群 Kubernetes 凭据，并通过 Agent 完成集群诊断与运维操作。',
  feishu: '将 Rainbond Agent 接入飞书，在协作会话中查询和处理平台问题。',
  inspection: '按计划自动执行巡检任务，并记录结果或发送飞书通知。',
  audit: '集中查看 Agent 对话、飞书和定时任务触发的操作记录。',
}
export function LicenseFeatureGate({ status, feature, children, onRetry, enterpriseId }) {
  if (status && status.state === 'valid') return children
  return (
    <LicenseRequiredPage
      status={status}
      feature={feature}
      onRetry={onRetry}
      enterpriseId={enterpriseId}
    />
  )
}

export default function LicenseRequiredPage({ status = {}, feature, onRetry, enterpriseId }) {
  const loading = status.state === 'loading'
  const openEnterpriseLicense = () => {
    if (enterpriseId) window.location.hash = `#/enterprise/${enterpriseId}/index`
  }
  return (
    <div className={styles.page}>
      <Result
        icon={<SafetyCertificateOutlined />}
        title={loading ? '正在读取当前平台授权' : '此功能需要 Rainbond 商业授权'}
        subTitle={FEATURE_COPY[feature] || '解锁 Rainbond Agent 企业运维能力。'}
        extra={
          loading ? null : (
            <Space wrap>
              <Button type="primary" onClick={openEnterpriseLicense} disabled={!enterpriseId}>
                获取商业授权
              </Button>
              <Button icon={<ReloadOutlined />} onClick={onRetry}>
                刷新授权状态
              </Button>
            </Space>
          )
        }
      >
        {!loading && (
          <div className={styles.details}>
            <Alert type={status.state === 'unavailable' ? 'warning' : 'info'} showIcon message="当前平台授权" />
            <Paragraph>{licenseReasonText(status)}</Paragraph>
            {status.expireAt > 0 && (
              <Text type="secondary">
                授权到期时间：{new Date(status.expireAt * 1000).toLocaleString()}
              </Text>
            )}
          </div>
        )}
      </Result>
    </div>
  )
}
