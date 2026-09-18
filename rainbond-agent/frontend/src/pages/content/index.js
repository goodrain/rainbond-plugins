import React, { Component } from 'react'
import { Tabs } from 'antd'
import AuditTab from './AuditTab'
import ConfigurationTab from './ConfigurationTab'
import InspectionTab from './InspectionTab'
import styles from './index.less'
import { setRequestContext } from '../../utils/request'
import { isEnterpriseAdmin } from './helpers'
import { getEnterpriseId } from './helpers'
import { queryEnterpriseLicense } from '../../api'
import { INITIAL_LICENSE_STATUS, normalizeEnterpriseLicense } from './license'
import { LicenseFeatureGate } from './LicenseRequiredPage'

export default class AiConsole extends Component {
  state = {
    activeTab: 'configuration',
    configurationSection: 'agent',
    licenseStatus: INITIAL_LICENSE_STATUS,
  }

  componentDidMount() {
    setRequestContext(this.props)
    this.loadLicense()
  }

  componentDidUpdate(prevProps) {
    if (prevProps !== this.props) {
      setRequestContext(this.props)
    }
    if (getEnterpriseId(prevProps) !== getEnterpriseId(this.props)) {
      this.loadLicense()
    }
  }

  loadLicense = () => {
    const enterpriseId = getEnterpriseId(this.props)
    if (!enterpriseId) {
      this.setState({
        licenseStatus: { ...INITIAL_LICENSE_STATUS, state: 'unavailable', reason: 'enterprise_unavailable' },
      })
      return
    }
    this.setState({ licenseStatus: INITIAL_LICENSE_STATUS })
    queryEnterpriseLicense(enterpriseId)
      .then((response) => {
        this.setState({ licenseStatus: normalizeEnterpriseLicense(response, enterpriseId) })
      })
      .catch((error) => {
        const status = error && error.response ? error.response.status : undefined
        const response = error && error.response ? error.response.data : undefined
        this.setState({
          licenseStatus: normalizeEnterpriseLicense(response, enterpriseId, status || 503),
        })
      })
  }

  openConfiguration = (section = 'agent') => {
    this.setState({ activeTab: 'configuration', configurationSection: section })
  }

  render() {
    const canManageScheduledTasks = isEnterpriseAdmin(this.props)
    const enterpriseId = getEnterpriseId(this.props)
    const gate = (feature, children) => (
      <LicenseFeatureGate
        status={this.state.licenseStatus}
        feature={feature}
        enterpriseId={enterpriseId}
        onRetry={this.loadLicense}
      >
        {children}
      </LicenseFeatureGate>
    )
    const tabItems = [
      {
        label: '配置',
        key: 'configuration',
        children: (
          <ConfigurationTab
            {...this.props}
            activeSection={this.state.configurationSection}
            licenseStatus={this.state.licenseStatus}
            enterpriseId={enterpriseId}
            onRetryLicense={this.loadLicense}
            onSectionChange={(configurationSection) => this.setState({ configurationSection })}
          />
        ),
      },
      ...(canManageScheduledTasks
        ? [
            {
              label: '定时任务',
              key: 'inspection',
              children: gate(
                'inspection',
                <InspectionTab {...this.props} onOpenConfiguration={this.openConfiguration} />
              ),
            },
          ]
        : []),
      {
        label: '操作记录',
        key: 'audit',
        children: gate('audit', <AuditTab {...this.props} />),
      },
    ]
    return (
      <div className={styles.page}>
        <Tabs
          className={styles.tabs}
          type="card"
          items={tabItems}
          activeKey={this.state.activeTab}
          onChange={(activeTab) => this.setState({ activeTab })}
        />
      </div>
    )
  }
}
