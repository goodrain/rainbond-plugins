import React, { Component } from 'react'
import { Alert, message, Modal, Segmented, Spin, Tabs } from 'antd'
import { ExclamationCircleOutlined } from '@ant-design/icons'
import {
  createQuota,
  deleteQuota,
  getGpuOverview,
  getGpuTypes,
  getRainbondGpuMetadata,
  getRainbondQuotaList,
  updateQuota
} from '@/api'
import GpuAllocationDrawer from './components/GpuAllocationDrawer'
import GpuComponentList from './components/GpuComponentList'
import GpuNodeList from './components/GpuNodeList'
import GpuOverview from './components/GpuOverview'
import QuotaList from './components/QuotaList'
import QuotaModal from './components/QuotaModal'
import { mapGpuOverview } from './utils'
import styles from './index.less'

const initialOverview = {
  totalNodes: 0,
  totalGPUs: 0,
  usedGPUs: 0,
  totalMemory: 0,
  usedMemory: 0,
  actualMemory: 0,
  avgUtilization: 0,
  memoryUtilization: 0
}

export default class GpuContent extends Component {
  constructor(props) {
    super(props)
    this.state = {
      gpuOverview: initialOverview,
      nodes: [],
      currentPage: 1,
      pageSize: 8,
      loading: true,
      error: null,
      quotaUsages: [],
      quotaLoading: false,
      activeTab: 'monitor',
      monitorView: 'node',
      quotaModalVisible: false,
      currentQuota: null,
      quotaFormLoading: false,
      allocationDrawerVisible: false,
      selectedGpu: null,
      gpuTypesList: [],
      teamList: [],
      componentMetadata: [],
      rawGpuData: null,
      regionName: ''
    }
    this.quotaFormRef = React.createRef()
  }

  componentDidMount() {
    const urlParams = new URLSearchParams(
      window.location.search || window.location.hash.split('?')[1]
    )
    const regionName =
      this.props?.globalUtile?.getCurrRegionName() ||
      urlParams.get('regionName')

    this.setState({ regionName }, () => {
      this.fetchRainbondTeamList()
      this.fetchGpuData()
      this.fetchGpuTypes()
    })
  }

  fetchRainbondTeamList = () => {
    this.props.dispatch({
      type: 'global/fetchEnterpriseTeams',
      payload: {
        page: 1,
        page_size: 1000,
        enterprise_id: this.props?.baseInfo?.currentUser?.enterprise_id
      },
      callback: (res) => {
        if (res && res.status_code === 200) {
          this.setState(
            {
              teamList: (res.bean && res.bean.list) || []
            },
            this.remapGpuData
          )
          this.fetchQuotaData()
        }
      }
    })
  }

  fetchRainbondMetadata = async (gpuData) => {
    const serviceIdSet = new Set()
    const nodes = gpuData?.nodes || []
    nodes.forEach((node) => {
      const cards = node.gpu_cards || []
      cards.forEach((card) => {
        const allocations = card.allocations || []
        allocations.forEach((allocation) => {
          if (allocation.service_id) {
            serviceIdSet.add(allocation.service_id)
          }
        })
      })
    })
    const serviceIds = Array.from(serviceIdSet)
    if (serviceIds.length === 0) return

    try {
      const components = await getRainbondGpuMetadata(
        this.props?.baseInfo?.currentUser?.enterprise_id,
        serviceIds
      )
      this.setState({ componentMetadata: components }, this.remapGpuData)
    } catch (error) {
      // GPU 指标仍可使用 Pod 标签中的名称，不阻塞资源监控页面。
    }
  }

  remapGpuData = () => {
    const {
      rawGpuData,
      teamList,
      componentMetadata,
      selectedGpu
    } = this.state
    if (!rawGpuData) return

    const mappedData = mapGpuOverview(rawGpuData, {
      teams: teamList,
      components: componentMetadata
    })
    let mappedSelection = selectedGpu
    if (selectedGpu) {
      const selectedNode = mappedData.nodes.find(
        (node) => node.name === selectedGpu.node.name
      )
      const selectedCard = selectedNode?.gpuCards.find(
        (card) => card.id === selectedGpu.card.id
      )
      mappedSelection =
        selectedNode && selectedCard
          ? { node: selectedNode, card: selectedCard }
          : null
    }

    this.setState({ ...mappedData, selectedGpu: mappedSelection })
  }

  fetchGpuData = async () => {
    try {
      this.setState({ loading: true, error: null })
      const response = await getGpuOverview(this.state.regionName)

      if (response && response.data) {
        this.setState(
          {
            rawGpuData: response.data,
            ...mapGpuOverview(response.data, {
              teams: this.state.teamList,
              components: this.state.componentMetadata
            }),
            loading: false
          },
          () => this.fetchRainbondMetadata(response.data)
        )
      }
    } catch (error) {
      this.setState({
        loading: false,
        error: '获取GPU数据失败，请稍后重试'
      })
    }
  }

  fetchGpuTypes = async () => {
    try {
      const res = await getGpuTypes(this.state.regionName)
      if (res && res.data && res.data.gpu_types) {
        this.setState({ gpuTypesList: res.data.gpu_types })
      }
    } catch (error) {
      console.error('获取GPU类型列表失败:', error)
    }
  }

  fetchQuotaData = async () => {
    try {
      this.setState({ quotaLoading: true })
      const response = await getRainbondQuotaList(this.state.regionName)

      if (response && response.data && response.data.quotas) {
        const quotaMap = new Map()
        response.data.quotas.forEach((quota) => {
          const existing = quotaMap.get(quota.namespace)
          if (!existing || (existing.id === 0 && quota.id !== 0)) {
            quotaMap.set(quota.namespace, quota)
          }
        })
        this.setState({
          quotaUsages: Array.from(quotaMap.values()),
          quotaLoading: false
        })
      } else {
        this.setState({ quotaLoading: false })
      }
    } catch (error) {
      this.setState({ quotaLoading: false })
    }
  }

  handleOpenQuotaModal = (record) => {
    this.setState(
      {
        quotaModalVisible: true,
        currentQuota: record
      },
      () => {
        setTimeout(() => {
          if (!this.quotaFormRef.current) return

          if (record.id !== 0) {
            const quotas = record.quotas || {}
            const firstQuotaKey = Object.keys(quotas)[0]
            const firstQuota = quotas[firstQuotaKey]
            this.quotaFormRef.current.setFieldsValue({
              resource_type:
                firstQuotaKey ||
                this.state.gpuTypesList[0]?.resource_name ||
                '',
              memory_limit: firstQuota?.memory_limit
                ? Math.round(firstQuota.memory_limit / 1024)
                : 0,
              description: record.description || '',
              enabled: record.enabled
            })
          } else {
            this.quotaFormRef.current.setFieldsValue({
              resource_type: this.state.gpuTypesList[0]?.resource_name || '',
              memory_limit: 0,
              description: '',
              enabled: true
            })
          }
        }, 200)
      }
    )
  }

  handleCloseQuotaModal = () => {
    this.setState({
      quotaModalVisible: false,
      currentQuota: null
    })
    if (this.quotaFormRef.current) {
      this.quotaFormRef.current.resetFields()
    }
  }

  handleSaveQuota = async () => {
    try {
      const values = await this.quotaFormRef.current.validateFields()
      const { currentQuota, regionName } = this.state
      const quotaData = {
        quotas: {
          [values.resource_type]: {
            memory_limit: values.memory_limit * 1024
          }
        },
        description: values.description,
        enabled: values.enabled
      }

      this.setState({ quotaFormLoading: true })
      if (currentQuota.id === 0) {
        quotaData.namespace = currentQuota.namespace
        quotaData.created_by = 'admin'
        await createQuota(regionName, quotaData)
        message.success('配额创建成功')
      } else {
        quotaData.updated_by = 'admin'
        await updateQuota(regionName, currentQuota.namespace, quotaData)
        message.success('配额更新成功')
      }

      this.setState({ quotaFormLoading: false })
      this.handleCloseQuotaModal()
      this.fetchQuotaData()
    } catch (error) {
      this.setState({ quotaFormLoading: false })
      message.error('保存失败: ' + (error.message || '未知错误'))
    }
  }

  handleDeleteQuota = (record) => {
    Modal.confirm({
      title: '确认重置',
      icon: <ExclamationCircleOutlined />,
      content: `确定要重置命名空间 "${record.namespace}" 的配额吗？重置后将删除所有配额配置。`,
      okText: '确定',
      okType: 'danger',
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteQuota(this.state.regionName, record.namespace)
          message.success('配额重置成功')
          this.handleCloseQuotaModal()
          this.fetchQuotaData()
        } catch (error) {
          message.error('重置失败: ' + (error.message || '未知错误'))
        }
      }
    })
  }

  handleOpenAllocationDrawer = (node, card) => {
    this.setState({
      allocationDrawerVisible: true,
      selectedGpu: { node, card }
    })
  }

  handleCloseAllocationDrawer = () => {
    this.setState({
      allocationDrawerVisible: false,
      selectedGpu: null
    })
  }

  renderContent() {
    const {
      gpuOverview,
      nodes,
      currentPage,
      pageSize,
      quotaUsages,
      quotaLoading,
      teamList,
      activeTab,
      monitorView
    } = this.state

    return (
      <>
        <GpuOverview overview={gpuOverview} />
        <div className={styles.resourceSection}>
          <Tabs
            activeKey={activeTab}
            onChange={(key) => this.setState({ activeTab: key })}
            size="large"
            className={styles.tabBarStyle}
            items={[
              {
                key: 'monitor',
                label: '资源监控',
                children: (
                  <>
                    <div className={styles.monitorViewToolbar}>
                      <Segmented
                        value={monitorView}
                        options={[
                          { label: '按节点', value: 'node' },
                          { label: '按组件', value: 'component' }
                        ]}
                        onChange={(value) =>
                          this.setState({ monitorView: value })
                        }
                      />
                    </div>
                    {monitorView === 'component' ? (
                      <GpuComponentList nodes={nodes} />
                    ) : (
                      <GpuNodeList
                        nodes={nodes}
                        currentPage={currentPage}
                        pageSize={pageSize}
                        onPageChange={(page) =>
                          this.setState({ currentPage: page })
                        }
                        onOpenAllocation={this.handleOpenAllocationDrawer}
                      />
                    )}
                  </>
                )
              },
              {
                key: 'quota',
                label: '资源配额',
                children: (
                  <QuotaList
                    quotaUsages={quotaUsages}
                    quotaLoading={quotaLoading}
                    teamList={teamList}
                    onOpenQuota={this.handleOpenQuotaModal}
                  />
                )
              }
            ]}
          />
        </div>
      </>
    )
  }

  render() {
    const { loading, error } = this.state

    if (loading) {
      return (
        <div className={styles.container}>
          <div style={{ textAlign: 'center', padding: '100px 0' }}>
            <Spin size="large" tip="正在加载GPU数据..." />
          </div>
        </div>
      )
    }

    if (error) {
      return (
        <div className={styles.container}>
          <Alert
            message="加载失败"
            description={error}
            type="error"
            showIcon
            action={<a onClick={this.fetchGpuData}>重试</a>}
          />
        </div>
      )
    }

    return (
      <div className={styles.container}>
        {this.renderContent()}
        <GpuAllocationDrawer
          open={this.state.allocationDrawerVisible}
          selectedGpu={this.state.selectedGpu}
          onClose={this.handleCloseAllocationDrawer}
        />
        <QuotaModal
          formRef={this.quotaFormRef}
          open={this.state.quotaModalVisible}
          currentQuota={this.state.currentQuota}
          loading={this.state.quotaFormLoading}
          gpuTypes={this.state.gpuTypesList}
          onSave={this.handleSaveQuota}
          onClose={this.handleCloseQuotaModal}
          onDelete={this.handleDeleteQuota}
        />
      </div>
    )
  }
}
