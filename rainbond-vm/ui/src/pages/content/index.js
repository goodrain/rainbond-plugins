import React, { Component } from 'react'
import {
  Button,
  Card,
  Empty,
  Input,
  notification,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd'
import {
  DeleteOutlined,
  PlusOutlined,
  SaveOutlined,
} from '@ant-design/icons'
import intl from 'react-intl-universal'
import {
  fetchInstallStatus,
  fetchKubeVirtConfig,
  updateKubeVirtConfig,
} from '../../api'
import styles from './index.less'

const featureGateModule = require('../../constants/featureGates')
const { Paragraph, Text, Title } = Typography
const {
  buildFeatureGateOptions,
  defaultFeatureGates,
  getFeatureGateMeta,
  isDefaultFeatureGate,
} = featureGateModule
const AUTO_REFRESH_INTERVAL = 10000
const FEATURE_GATE_OPTIONS = buildFeatureGateOptions()

export default class index extends Component {
  constructor(props) {
    super(props)
    this.autoRefreshTimer = null
    this.isUnmounted = false
    this.loadingData = false
    this.state = {
      loading: true,
      saving: false,
      installStatus: null,
      loadIssues: [],
      lastSyncedEditableConfig: {
        featureGates: [],
        pciHostDevices: [],
        usb: [],
      },
      config: {
        kubevirtExists: false,
        phase: '',
        conditions: [],
        featureGates: [],
        pciHostDevices: [],
        usb: [],
      },
    }
  }

  componentDidMount() {
    this.isUnmounted = false
    this.loadData()
    this.startAutoRefresh()
  }

  componentWillUnmount() {
    this.isUnmounted = true
    this.stopAutoRefresh()
  }

  startAutoRefresh = () => {
    this.stopAutoRefresh()
    this.autoRefreshTimer = setInterval(() => {
      this.loadData({ showLoading: false })
    }, AUTO_REFRESH_INTERVAL)
  }

  stopAutoRefresh = () => {
    if (this.autoRefreshTimer) {
      clearInterval(this.autoRefreshTimer)
      this.autoRefreshTimer = null
    }
  }

  normalizeConfig = config => ({
    kubevirtExists: !!config?.kubevirtExists,
    phase: config?.phase || '',
    conditions: config?.conditions || [],
    featureGates: config?.featureGates || [],
    pciHostDevices: config?.pciHostDevices || [],
    usb: config?.usb || [],
  })

  getEditableConfig = config => ({
    featureGates: config?.featureGates || [],
    pciHostDevices: config?.pciHostDevices || [],
    usb: config?.usb || [],
  })

  hasUnsavedChanges = (config, lastSyncedEditableConfig = this.state.lastSyncedEditableConfig) => {
    return JSON.stringify(this.getEditableConfig(config)) !== JSON.stringify(lastSyncedEditableConfig)
  }

  containsChineseText = value => /[\u4e00-\u9fa5]/.test(value || '')

  getErrorText = (error, fallbackKey) => {
    const rawMessage = error?.response?.data?.message || error?.message || ''
    if (!rawMessage) {
      return intl.get(fallbackKey)
    }
    if (this.containsChineseText(rawMessage)) {
      return rawMessage
    }

    const message = rawMessage.toLowerCase()
    if (
      message.includes('network error') ||
      message.includes('connection refused') ||
      message.includes('dial tcp') ||
      message.includes('i/o timeout') ||
      message.includes('service unavailable') ||
      message.includes('timeout')
    ) {
      return intl.get('health.error.backendUnavailable')
    }
    if (message.includes('forbidden') || message.includes('unauthorized')) {
      return intl.get('health.error.permissionDenied')
    }
    if (
      message.includes('not found') ||
      message.includes('the server could not find the requested resource') ||
      message.includes('no matches for kind')
    ) {
      return intl.get('health.error.resourceNotFound')
    }
    if (message.includes('context canceled')) {
      return intl.get('health.error.requestCanceled')
    }
    return intl.get(fallbackKey)
  }

  getPhaseText = phase => {
    const phaseTextMap = {
      Deployed: intl.get('health.phase.deployed'),
      Deploying: intl.get('health.phase.deploying'),
      Creating: intl.get('health.phase.creating'),
      Provisioning: intl.get('health.phase.creating'),
      Failed: intl.get('health.phase.failed'),
      Error: intl.get('health.phase.error'),
      Deleted: intl.get('health.phase.deleted'),
    }
    return phaseTextMap[phase] || phase || intl.get('status.unknown')
  }

  getConditionByType = (type, conditions = this.state.config.conditions) => {
    return conditions.find(condition => condition.type === type)
  }

  isConditionTrue = condition => {
    return `${condition?.status || ''}`.toLowerCase() === 'true'
  }

  getConditionIssueText = condition => {
    if (!condition) {
      return ''
    }

    if (condition.type === 'Degraded' && this.isConditionTrue(condition)) {
      return intl.get('health.reason.degraded')
    }
    if (condition.type === 'Progressing' && this.isConditionTrue(condition)) {
      return intl.get('health.reason.progressing')
    }
    if (condition.type === 'Available' && !this.isConditionTrue(condition)) {
      return intl.get('health.reason.notAvailable')
    }
    if (condition.type === 'Created' && !this.isConditionTrue(condition)) {
      return intl.get('health.reason.notCreated')
    }
    return ''
  }

  dedupeMessages = messages => {
    return messages.filter((message, index) => message && messages.indexOf(message) === index)
  }

  getHealthStatus = () => {
    const { loading, installStatus, loadIssues, config } = this.state

    if (loading && !installStatus && loadIssues.length === 0 && !config.kubevirtExists) {
      return {
        status: 'checking',
        title: intl.get('health.title.checking'),
        summary: intl.get('health.summary.checking'),
        description: intl.get('health.description.checking'),
        reasons: [],
      }
    }

    const reasons = [...loadIssues]

    if (installStatus) {
      if (!installStatus.kubevirtCRDReady) {
        reasons.push(intl.get('health.reason.kubevirtCRDMissing'))
      }
      if (!installStatus.kubevirtCRExists) {
        reasons.push(intl.get('health.reason.kubevirtCRMissing'))
      }
      if (!installStatus.cdiCRDReady) {
        reasons.push(intl.get('health.reason.cdiCRDMissing'))
      }
      if (!installStatus.cdiCRExists) {
        reasons.push(intl.get('health.reason.cdiCRMissing'))
      }
    }

    if (config.kubevirtExists) {
      reasons.push(this.getConditionIssueText(this.getConditionByType('Degraded', config.conditions)))
      reasons.push(this.getConditionIssueText(this.getConditionByType('Progressing', config.conditions)))
      reasons.push(this.getConditionIssueText(this.getConditionByType('Available', config.conditions)))
      reasons.push(this.getConditionIssueText(this.getConditionByType('Created', config.conditions)))
    } else if (installStatus?.kubevirtCRExists) {
      reasons.push(intl.get('health.reason.kubevirtConfigUnavailable'))
    }

    const normalizedReasons = this.dedupeMessages(reasons)
    const availableCondition = this.getConditionByType('Available', config.conditions)
    const degradedCondition = this.getConditionByType('Degraded', config.conditions)
    const progressingCondition = this.getConditionByType('Progressing', config.conditions)
    const phaseText = this.getPhaseText(config.phase)
    const isHealthy =
      normalizedReasons.length === 0 &&
      installStatus?.kubevirtCRDReady &&
      installStatus?.kubevirtCRExists &&
      installStatus?.cdiCRDReady &&
      installStatus?.cdiCRExists &&
      config.kubevirtExists &&
      this.isConditionTrue(availableCondition) &&
      !this.isConditionTrue(degradedCondition) &&
      !this.isConditionTrue(progressingCondition)

    if (isHealthy) {
      return {
        status: 'healthy',
        title: intl.get('health.title.healthy'),
        summary: intl.get('health.summary.healthy'),
        description: intl.get('health.description.healthy', { phase: phaseText }),
        reasons: [],
      }
    }

    return {
      status: 'unhealthy',
      title: intl.get('health.title.unhealthy'),
      summary: intl.get('health.summary.unhealthy'),
      description: intl.get('health.description.unhealthy', { phase: phaseText }),
      reasons: normalizedReasons.length > 0 ? normalizedReasons : [intl.get('health.reason.generic')],
    }
  }

  loadData = async ({ showLoading = true } = {}) => {
    if (this.loadingData || (!showLoading && this.state.saving)) {
      return
    }

    this.loadingData = true
    if (showLoading) {
      this.setState({ loading: true })
    }

    try {
      const [installStatusResult, configResult] = await Promise.allSettled([
        fetchInstallStatus(this.props.baseInfo),
        fetchKubeVirtConfig(this.props.baseInfo),
      ])

      if (this.isUnmounted) {
        return
      }

      const loadIssues = []
      const installStatus = installStatusResult.status === 'fulfilled' ? installStatusResult.value : null
      const normalizedConfig = configResult.status === 'fulfilled'
        ? this.normalizeConfig(configResult.value)
        : null

      if (installStatusResult.status === 'rejected') {
        loadIssues.push(this.getErrorText(installStatusResult.reason, 'health.error.loadStatus'))
      }
      if (configResult.status === 'rejected') {
        loadIssues.push(this.getErrorText(configResult.reason, 'health.error.loadConfig'))
      }

      this.setState(prevState => {
        const hasUnsavedChanges = this.hasUnsavedChanges(prevState.config, prevState.lastSyncedEditableConfig)
        return {
          loading: false,
          installStatus,
          loadIssues,
          lastSyncedEditableConfig: hasUnsavedChanges
            ? prevState.lastSyncedEditableConfig
            : normalizedConfig
              ? this.getEditableConfig(normalizedConfig)
              : prevState.lastSyncedEditableConfig,
          config: normalizedConfig
            ? hasUnsavedChanges
              ? {
                  ...prevState.config,
                  kubevirtExists: normalizedConfig.kubevirtExists,
                  phase: normalizedConfig.phase,
                  conditions: normalizedConfig.conditions,
                }
              : normalizedConfig
            : prevState.config,
        }
      })
    } catch (error) {
      if (!this.isUnmounted) {
        this.setState({
          loading: false,
          loadIssues: [this.getErrorText(error, 'health.error.loadGeneric')],
        })
        if (showLoading) {
          notification.error({
            message: intl.get('message.loadFailed'),
            description: this.getErrorText(error, 'health.error.loadGeneric'),
          })
        }
      }
    } finally {
      this.loadingData = false
    }
  }

  handleFeatureGatesChange = featureGates => {
    this.setState(prevState => ({
      config: {
        ...prevState.config,
        featureGates,
      },
    }))
  }

  updatePCIField = (index, field, value) => {
    this.setState(prevState => {
      const pciHostDevices = [...prevState.config.pciHostDevices]
      pciHostDevices[index] = {
        ...pciHostDevices[index],
        [field]: value,
      }
      return {
        config: {
          ...prevState.config,
          pciHostDevices,
        },
      }
    })
  }

  addPCIDevice = () => {
    this.setState(prevState => ({
      config: {
        ...prevState.config,
        pciHostDevices: [
          ...prevState.config.pciHostDevices,
          { pciVendorSelector: '', resourceName: '' },
        ],
      },
    }))
  }

  removePCIDevice = index => {
    this.setState(prevState => ({
      config: {
        ...prevState.config,
        pciHostDevices: prevState.config.pciHostDevices.filter((_, deviceIndex) => deviceIndex !== index),
      },
    }))
  }

  updateUSBDeviceField = (index, field, value) => {
    this.setState(prevState => {
      const usb = [...prevState.config.usb]
      usb[index] = {
        ...usb[index],
        [field]: value,
      }
      return {
        config: {
          ...prevState.config,
          usb,
        },
      }
    })
  }

  updateUSBSelectorField = (deviceIndex, selectorIndex, field, value) => {
    this.setState(prevState => {
      const usb = [...prevState.config.usb]
      const selectors = [...(usb[deviceIndex].selectors || [])]
      selectors[selectorIndex] = {
        ...selectors[selectorIndex],
        [field]: value,
      }
      usb[deviceIndex] = {
        ...usb[deviceIndex],
        selectors,
      }
      return {
        config: {
          ...prevState.config,
          usb,
        },
      }
    })
  }

  addUSBDevice = () => {
    this.setState(prevState => ({
      config: {
        ...prevState.config,
        usb: [
          ...prevState.config.usb,
          {
            resourceName: '',
            selectors: [{ vendor: '', product: '' }],
          },
        ],
      },
    }))
  }

  removeUSBDevice = index => {
    this.setState(prevState => ({
      config: {
        ...prevState.config,
        usb: prevState.config.usb.filter((_, deviceIndex) => deviceIndex !== index),
      },
    }))
  }

  addUSBSelector = deviceIndex => {
    this.setState(prevState => {
      const usb = [...prevState.config.usb]
      usb[deviceIndex] = {
        ...usb[deviceIndex],
        selectors: [...(usb[deviceIndex].selectors || []), { vendor: '', product: '' }],
      }
      return {
        config: {
          ...prevState.config,
          usb,
        },
      }
    })
  }

  removeUSBSelector = (deviceIndex, selectorIndex) => {
    this.setState(prevState => {
      const usb = [...prevState.config.usb]
      usb[deviceIndex] = {
        ...usb[deviceIndex],
        selectors: (usb[deviceIndex].selectors || []).filter((_, currentIndex) => currentIndex !== selectorIndex),
      }
      return {
        config: {
          ...prevState.config,
          usb,
        },
      }
    })
  }

  handleSave = async () => {
    this.setState({ saving: true })
    try {
      const updated = await updateKubeVirtConfig(this.props.baseInfo, {
        featureGates: this.state.config.featureGates,
        pciHostDevices: this.state.config.pciHostDevices,
        usb: this.state.config.usb,
      })
      const normalizedConfig = this.normalizeConfig(updated)
      this.setState({
        saving: false,
        lastSyncedEditableConfig: this.getEditableConfig(normalizedConfig),
        config: normalizedConfig,
      })
      notification.success({
        message: intl.get('message.saveSuccess'),
      })
    } catch (error) {
      this.setState({ saving: false })
      notification.error({
        message: intl.get('message.saveFailed'),
        description: this.getErrorText(error, 'health.error.saveConfig'),
      })
    }
  }

  getDefaultFeatureGateLabels = () => {
    return defaultFeatureGates.map(gate => getFeatureGateMeta(gate).titleZh).join('、')
  }

  renderFeatureGateSummary = () => {
    const { featureGates } = this.state.config

    if (!featureGates.length) {
      return <Text type="secondary">{intl.get('featureGates.empty')}</Text>
    }

    return (
      <div className={styles.featureGateSummaryList}>
        {featureGates.map(gate => {
          const meta = getFeatureGateMeta(gate)
          return (
            <div key={gate} className={styles.featureGateSummaryCard}>
              <div className={styles.featureGateSummaryHeader}>
                <div className={styles.featureGateTitleBlock}>
                  <Text strong>{meta.titleZh}</Text>
                  <Text type="secondary" className={styles.featureGateCode}>
                    {meta.value}
                  </Text>
                </div>
                {isDefaultFeatureGate(gate) && (
                  <Tag color="blue">{intl.get('featureGates.defaultBadge')}</Tag>
                )}
              </div>
              <Text type="secondary">{meta.descriptionZh}</Text>
            </div>
          )
        })}
      </div>
    )
  }

  renderPCISection = () => {
    const { pciHostDevices } = this.state.config
    return (
      <Card
        title={intl.get('section.pci')}
        extra={
          <Button type="dashed" icon={<PlusOutlined />} onClick={this.addPCIDevice}>
            {intl.get('action.add')}
          </Button>
        }
      >
        {pciHostDevices.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get('empty.pci')} />
        ) : (
          <div className={styles.editorList}>
            {pciHostDevices.map((device, index) => (
              <div key={`pci-${index}`} className={styles.editorRow}>
                <Input
                  value={device.pciVendorSelector}
                  placeholder="10DE:2208"
                  onChange={event => this.updatePCIField(index, 'pciVendorSelector', event.target.value)}
                />
                <Input
                  value={device.resourceName}
                  placeholder="nvidia.com/rtx3080ti"
                  onChange={event => this.updatePCIField(index, 'resourceName', event.target.value)}
                />
                <Button
                  danger
                  type="text"
                  icon={<DeleteOutlined />}
                  onClick={() => this.removePCIDevice(index)}
                />
              </div>
            ))}
          </div>
        )}
      </Card>
    )
  }

  renderUSBSection = () => {
    const { usb } = this.state.config
    return (
      <Card
        title={intl.get('section.usb')}
        extra={
          <Button type="dashed" icon={<PlusOutlined />} onClick={this.addUSBDevice}>
            {intl.get('action.addDevice')}
          </Button>
        }
      >
        {usb.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get('empty.usb')} />
        ) : (
          <div className={styles.usbList}>
            {usb.map((device, deviceIndex) => (
              <div key={`usb-${deviceIndex}`} className={styles.usbCard}>
                <div className={styles.usbHeader}>
                  <Input
                    value={device.resourceName}
                    placeholder="kubevirt.io/storage"
                    onChange={event => this.updateUSBDeviceField(deviceIndex, 'resourceName', event.target.value)}
                  />
                  <Space>
                    <Button type="dashed" size="small" onClick={() => this.addUSBSelector(deviceIndex)}>
                      {intl.get('action.addSelector')}
                    </Button>
                    <Button
                      danger
                      type="text"
                      icon={<DeleteOutlined />}
                      onClick={() => this.removeUSBDevice(deviceIndex)}
                    />
                  </Space>
                </div>
                {(device.selectors || []).map((selector, selectorIndex) => (
                  <div key={`usb-${deviceIndex}-selector-${selectorIndex}`} className={styles.selectorRow}>
                    <Input
                      value={selector.vendor}
                      placeholder="08e2"
                      onChange={event => this.updateUSBSelectorField(deviceIndex, selectorIndex, 'vendor', event.target.value)}
                    />
                    <Input
                      value={selector.product}
                      placeholder="0008"
                      onChange={event => this.updateUSBSelectorField(deviceIndex, selectorIndex, 'product', event.target.value)}
                    />
                    <Button
                      danger
                      type="text"
                      icon={<DeleteOutlined />}
                      onClick={() => this.removeUSBSelector(deviceIndex, selectorIndex)}
                    />
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
      </Card>
    )
  }

  render() {
    const { loading, saving, installStatus, loadIssues, config } = this.state
    const canSave = !!installStatus?.kubevirtCRExists && loadIssues.length === 0
    const healthStatus = this.getHealthStatus()
    const healthBadgeClassName = {
      healthy: styles.healthBadgeHealthy,
      unhealthy: styles.healthBadgeUnhealthy,
      checking: styles.healthBadgeChecking,
    }[healthStatus.status]

    return (
      <Spin spinning={loading}>
        <div className={styles.container}>
          <div className={styles.hero}>
            <div>
              <Title level={3}>{intl.get('page.title')}</Title>
              <Paragraph className={styles.heroText}>
                {intl.get('page.description')}
              </Paragraph>
            </div>
            <Space className={styles.heroActions}>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={saving}
                disabled={!canSave}
                onClick={this.handleSave}
              >
                {intl.get('action.save')}
              </Button>
            </Space>
          </div>

          <Card title={intl.get('section.health')}>
            <div className={styles.healthPanel}>
              <div className={styles.healthHeader}>
                <span className={`${styles.healthBadge} ${healthBadgeClassName}`}>
                  {healthStatus.title}
                </span>
                <div className={styles.healthContent}>
                  <Text className={styles.healthSummary}>{healthStatus.summary}</Text>
                  <Paragraph className={styles.healthDescription}>
                    {healthStatus.description}
                  </Paragraph>
                </div>
              </div>
              {healthStatus.reasons.length > 0 && (
                <div className={styles.healthReasons}>
                  <Text className={styles.healthReasonTitle}>
                    {intl.get('health.reasonTitle')}
                  </Text>
                  <div className={styles.healthReasonList}>
                    {healthStatus.reasons.map(reason => (
                      <div key={reason} className={styles.healthReasonItem}>
                        {reason}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Card>

          <Card title={intl.get('section.featureGates')}>
            <div className={styles.featureGateIntro}>
              <Text type="secondary">{intl.get('featureGates.helper')}</Text>
              <Text type="secondary">
                {intl.get('featureGates.defaultEnabled')}: {this.getDefaultFeatureGateLabels()}
              </Text>
            </div>
            <Select
              mode="tags"
              className={styles.fullWidth}
              value={config.featureGates}
              tokenSeparators={[',']}
              placeholder={intl.get('placeholder.featureGates')}
              options={FEATURE_GATE_OPTIONS}
              optionFilterProp="label"
              filterOption={(input, option) =>
                (option?.searchText || option?.data?.searchText || '').includes(input.toLowerCase())
              }
              optionRender={option => (
                <div className={styles.featureGateOption}>
                  <div className={styles.featureGateOptionHeader}>
                    <div className={styles.featureGateTitleBlock}>
                      <Text strong>{option.data.titleZh}</Text>
                      <Text type="secondary" className={styles.featureGateCode}>
                        {option.data.value}
                      </Text>
                    </div>
                    {option.data.isDefault && (
                      <Tag color="blue">{intl.get('featureGates.defaultBadge')}</Tag>
                    )}
                  </div>
                  <Text type="secondary">{option.data.descriptionZh}</Text>
                </div>
              )}
              onChange={this.handleFeatureGatesChange}
            />
            <div className={styles.featureGateSelectedBlock}>
              <Text strong>{intl.get('featureGates.selected')}</Text>
              {this.renderFeatureGateSummary()}
            </div>
          </Card>

          {this.renderPCISection()}
          {this.renderUSBSection()}
        </div>
      </Spin>
    )
  }
}
