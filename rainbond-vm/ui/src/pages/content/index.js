import React, { Component } from 'react'
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
  Input,
  notification,
  Row,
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

const { Paragraph, Text, Title } = Typography
const AUTO_REFRESH_INTERVAL = 10000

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

  loadData = async ({ showLoading = true } = {}) => {
    if (this.loadingData || (!showLoading && this.state.saving)) {
      return
    }

    this.loadingData = true
    if (showLoading) {
      this.setState({ loading: true })
    }

    try {
      const [installStatus, config] = await Promise.all([
        fetchInstallStatus(this.props.baseInfo),
        fetchKubeVirtConfig(this.props.baseInfo),
      ])
      const normalizedConfig = this.normalizeConfig(config)

      if (this.isUnmounted) {
        return
      }

      this.setState(prevState => {
        const hasUnsavedChanges = this.hasUnsavedChanges(prevState.config, prevState.lastSyncedEditableConfig)
        return {
          loading: false,
          installStatus,
          lastSyncedEditableConfig: hasUnsavedChanges
            ? prevState.lastSyncedEditableConfig
            : this.getEditableConfig(normalizedConfig),
          config: hasUnsavedChanges
            ? {
                ...prevState.config,
                kubevirtExists: normalizedConfig.kubevirtExists,
                phase: normalizedConfig.phase,
                conditions: normalizedConfig.conditions,
              }
            : normalizedConfig,
        }
      })
    } catch (error) {
      if (!this.isUnmounted) {
        this.setState({ loading: false })
        if (showLoading) {
          notification.error({
            message: intl.get('message.loadFailed'),
            description: error?.response?.data?.message || error?.message,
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
        description: error?.response?.data?.message || error?.message,
      })
    }
  }

  renderStatusCard = (label, ready, exists) => {
    const status = ready ? (exists ? 'success' : 'processing') : 'default'
    return (
      <Card className={styles.statusCard} bordered={false}>
        <Text className={styles.statusLabel}>{label}</Text>
        <div className={styles.statusValues}>
          <Tag color={ready ? 'green' : 'default'}>
            {ready ? intl.get('status.ready') : intl.get('status.waiting')}
          </Tag>
          <Tag color={status === 'success' ? 'blue' : 'gold'}>
            {exists ? intl.get('status.created') : intl.get('status.missing')}
          </Tag>
        </div>
      </Card>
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
    const { loading, saving, installStatus, config } = this.state
    const canSave = !!installStatus?.kubevirtCRExists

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

          {!canSave && (
            <Alert
              type="warning"
              showIcon
              message={intl.get('alert.kubevirtMissing')}
              description={intl.get('alert.kubevirtMissingDesc')}
            />
          )}

          <Row gutter={[16, 16]} className={styles.statusGrid}>
            <Col xs={24} md={12} xl={6}>
              {this.renderStatusCard(intl.get('status.kubevirtCRD'), !!installStatus?.kubevirtCRDReady, !!installStatus?.kubevirtCRDReady)}
            </Col>
            <Col xs={24} md={12} xl={6}>
              {this.renderStatusCard(intl.get('status.kubevirtCR'), !!installStatus?.kubevirtCRDReady, !!installStatus?.kubevirtCRExists)}
            </Col>
            <Col xs={24} md={12} xl={6}>
              {this.renderStatusCard(intl.get('status.cdiCRD'), !!installStatus?.cdiCRDReady, !!installStatus?.cdiCRDReady)}
            </Col>
            <Col xs={24} md={12} xl={6}>
              {this.renderStatusCard(intl.get('status.cdiCR'), !!installStatus?.cdiCRDReady, !!installStatus?.cdiCRExists)}
            </Col>
          </Row>

          <Card title={intl.get('section.overview')}>
            <Space size={[8, 8]} wrap>
              <Tag color={config.phase ? 'blue' : 'default'}>
                {intl.get('label.phase')}: {config.phase || intl.get('status.unknown')}
              </Tag>
              {config.conditions.map(condition => (
                <Tag key={condition.type} color={condition.status === 'True' ? 'green' : 'default'}>
                  {condition.type}: {condition.status}
                </Tag>
              ))}
            </Space>
          </Card>

          <Card title={intl.get('section.featureGates')}>
            <Select
              mode="tags"
              className={styles.fullWidth}
              value={config.featureGates}
              tokenSeparators={[',']}
              placeholder={intl.get('placeholder.featureGates')}
              onChange={this.handleFeatureGatesChange}
            />
          </Card>

          {this.renderPCISection()}
          {this.renderUSBSection()}
        </div>
      </Spin>
    )
  }
}
