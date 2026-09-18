import React, { Component } from 'react'
import { Tabs } from 'antd'
import AgentConfigurationTab from './AgentConfigurationTab'
import FeishuBindingTab from './FeishuBindingTab'
import KubernetesCredentialsTab from './KubernetesCredentialsTab'
import { isEnterpriseAdmin } from './helpers'
import { LicenseFeatureGate } from './LicenseRequiredPage'

export default class ConfigurationTab extends Component {
  render() {
    const canManageFeishu = isEnterpriseAdmin(this.props)
    const gate = (feature, children) => (
      <LicenseFeatureGate
        status={this.props.licenseStatus}
        feature={feature}
        enterpriseId={this.props.enterpriseId}
        onRetry={this.props.onRetryLicense}
      >
        {children}
      </LicenseFeatureGate>
    )
    const items = [
      {
        key: 'agent',
        label: 'Agent 配置',
        children: <AgentConfigurationTab {...this.props} />,
      },
      {
        key: 'kubernetes',
        label: 'Kubernetes 多集群凭据',
        children: gate('kubernetes', <KubernetesCredentialsTab {...this.props} />),
      },
      ...(canManageFeishu
        ? [
            {
              key: 'feishu',
              label: '飞书 IM 对接',
              children: gate('feishu', <FeishuBindingTab {...this.props} />),
            },
          ]
        : []),
    ]

    return (
      <Tabs
        tabPosition="left"
        items={items}
        activeKey={this.props.activeSection || 'agent'}
        onChange={this.props.onSectionChange}
      />
    )
  }
}
