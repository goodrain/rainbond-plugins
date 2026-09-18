import React, { Component } from 'react'
import { Card, Form, Radio, InputNumber, Progress, Row, Col, Divider, message, Spin, Modal, Button } from 'antd'
import { getQuotaUsageByNamespace, getComponentGpuConfig, updateComponentGpuConfig, createComponentGpuConfig, getGpuTypes, deleteComponentGpuConfig, getGpuOverview } from '@/api'
import { getGpuVendorIcon, getGpuVendorConfig } from '@/utils/global'
import styles from './index.less'

export default class index extends Component {
  constructor(props) {
    super(props)
    this.state = {
      // GPU 配置
      gpuEnabled: false, // 前端UI控制，不传给后端
      gpuCount: 0,
      gpuMemory: 0,
      componentMemoryUsed: 0,
      gpuType: '',
      exclusiveMode: false, // 独占模式

      // 团队配额使用情况
      quotaStats: {
        totalGpuCards: 0,
        usedGpuCards: 0,
        totalMemory: 0, // GB
        allocatedMemory: 0, // GB
      },

      // GPU类型列表
      gpuTypesList: [],

      // 加载状态
      loading: true,
      quotaLoading: true,
      configLoading: true,

      // 当前命名空间
      namespace: '',

      // 组件 ID (从 props 或 URL 获取)
      serviceId: '',

      // 配置是否存在
      configExists: false,

      // Region名称
      regionName: '',

      // 是否有配额限制
      hasQuotaLimit: true
    }
  }

  componentDidMount() {
    this.initData()
  }

  // 初始化数据
  initData = async () => {
    try {
      // 获取 regionName
      const urlParams = new URLSearchParams(window.location.search || window.location.hash.split('?')[1]);
      const region_name = urlParams.get('regionName');
      const regionName = this.props?.globalUtile?.getCurrRegionName() || region_name

      // 获取当前 region 名称
      const currentRegion = this.props?.globalUtile?.getCurrTeamName()

      // GPU 配置目前以 service_alias 为键；新宿主会直接传入该字段，
      // 旧宿主则从地址栏的 componentID 回退获取。
      const serviceId =
        this.props?.baseInfo?.service_alias ||
        this.props?.globalUtile?.getSlidePanelComponentID() ||
        this.props?.baseInfo?.service_id ||
        ''

      this.setState({ regionName })

      // 先获取团队列表，根据 region 匹配获取 namespace
      this.props.dispatch({
        type: 'global/fetchEnterpriseTeams',
        payload: {
          page: 1,
          page_size: 1000,
          enterprise_id: this.props?.baseInfo?.currentUser?.enterprise_id,
        },
        callback: async (res) => {
          if (res && res.status_code === 200) {
            const teamList = (res.bean && res.bean.list) || []

            // 根据当前 region 查找对应的 namespace
            let namespace = ''
            const currentTeam = teamList.find(team => team.team_name === currentRegion)

            if (currentTeam) {
              namespace = currentTeam.namespace
            } else {
              // 如果没找到匹配的，使用第一个团队的 namespace 作为默认值
              namespace = teamList.length > 0 ? teamList[0].namespace : ''
            }


            this.setState({ namespace, serviceId })

            // 并行加载数据 - 先不加载配额，等启用时再加载
            await Promise.all([
              this.fetchGpuTypes(),
              this.fetchComponentGpuConfig(serviceId)
            ])

            this.setState({ loading: false })
          } else {
            message.error('获取团队列表失败')
            this.setState({ loading: false })
          }
        }
      })

    } catch (error) {
      message.error('加载数据失败')
      this.setState({ loading: false })
    }
  }

  // 获取配额使用情况
  fetchQuotaUsage = async (namespace) => {
    if (!namespace) {
      this.setState({ quotaLoading: false })
      return
    }

    try {
      const { regionName } = this.state
      const res = await getQuotaUsageByNamespace(regionName, namespace)
      if (res && res.data) {
        const { gpu_type_usage = [], enabled } = res.data

        // 汇总所有GPU类型的显存配额（只统计显存，不统计GPU卡数）
        let totalMemory = 0
        let allocatedMemory = 0

        gpu_type_usage.forEach(item => {
          totalMemory += item.memory_limit || 0
          allocatedMemory += item.memory_used || 0
        })

        // 无论是否有配额，都调用集群总览接口获取GPU卡总数
        await this.fetchGpuOverview()

        // 如果有显存配额限制，更新显存数据
        if (totalMemory > 0) {
          this.setState({
            quotaStats: {
              ...this.state.quotaStats, // 保留GPU卡数据
              totalMemory: Math.round(totalMemory / 1024), // 转换为 GB
              allocatedMemory: Math.round(allocatedMemory / 1024), // 转换为 GB
            },
            quotaEnabled: enabled,
            hasQuotaLimit: true // 有显存配额限制
          })
        } else {
          // 没有显存配额限制，hasQuotaLimit 已在 fetchGpuOverview 中设置为 false
          this.setState({
            quotaEnabled: enabled
          })
        }
      }
    } catch (error) {
      // 配额获取失败时，尝试获取集群资源
      await this.fetchGpuOverview()
    } finally {
      this.setState({ quotaLoading: false })
    }
  }

  // 获取GPU类型列表
  fetchGpuTypes = async () => {
    try {
      const { regionName } = this.state
      const res = await getGpuTypes(regionName)
      if (res && res.data && res.data.gpu_types) {
        this.setState({ gpuTypesList: res.data.gpu_types })
      }
    } catch (error) {
      console.error('获取GPU类型列表失败:', error)
    }
  }

  // 获取组件GPU配置
  fetchComponentGpuConfig = async (serviceId) => {
    try {
      const { regionName } = this.state
      const res = await getComponentGpuConfig(regionName, serviceId)
      if (res && res.data) {
        const {
          gpu_count,
          gpu_memory,
          gpu_memory_used,
          gpu_type,
          exclusive_mode
        } = res.data

        // 如果有配置且 gpu_count > 0，认为GPU已启用
        const gpuEnabled = gpu_count > 0

        this.setState({
          gpuEnabled,
          gpuCount: gpu_count || 0,
          gpuMemory: gpu_memory ? Math.round(gpu_memory / 1024) : 0, // 转换为 GB
          componentMemoryUsed: gpu_memory_used
            ? Math.round((gpu_memory_used / 1024) * 10) / 10
            : 0,
          gpuType: gpu_type || '',
          exclusiveMode: exclusive_mode || false,
          configExists: true
        })

        // 如果GPU已启用，加载配额数据
        if (gpuEnabled && this.state.namespace) {
          await this.fetchQuotaUsage(this.state.namespace)
        }
      }
    } catch (error) {
      // 404 表示配置不存在，这是正常情况，调用总览接口获取整体信息
      if (error.response && error.response.status === 404) {
        this.setState({ configExists: false })
        // 获取GPU总览信息
        await this.fetchGpuOverview()
      }
    } finally {
      this.setState({ configLoading: false })
    }
  }

  // 获取GPU总览信息（获取集群GPU卡总数和总显存）
  fetchGpuOverview = async () => {
    try {
      const { regionName } = this.state
      const res = await getGpuOverview(regionName)
      if (res && res.data) {
        const { total_gpus, total_memory } = res.data

        // 更新GPU卡数和集群总显存
        // 如果后续有显存配额，会被 fetchQuotaUsage 覆盖
        this.setState({
          quotaStats: {
            ...this.state.quotaStats,
            totalGpuCards: total_gpus || 0,
            usedGpuCards: 0, // GPU卡数不展示已使用
            totalMemory: Math.round((total_memory || 0) / 1024), // MiB to GB - 集群总显存
            allocatedMemory: 0, // 默认为0，如果有配额会被覆盖
          },
          quotaLoading: false,
          hasQuotaLimit: false // 默认无配额限制，如果有显存配额会被覆盖
        })
      }
    } catch (error) {
      console.error('获取GPU总览失败:', error)
      this.setState({ quotaLoading: false })
    }
  }

  handleGpuEnabledChange = (e) => {
    const enabled = e.target.value

    // 如果禁用GPU且配置存在，弹出确认框删除
    if (!enabled && this.state.configExists) {
      this.handleDelete()
      return
    }

    // 如果禁用GPU且配置不存在，直接重置状态
    if (!enabled && !this.state.configExists) {
      this.setState({
        gpuEnabled: false,
        gpuCount: 0,
        gpuMemory: 0,
        componentMemoryUsed: 0,
        gpuType: '',
        exclusiveMode: false
      })
      return
    }

    this.setState({ gpuEnabled: enabled })

    // 如果启用GPU，加载配额数据并设置默认GPU类型
    if (enabled) {
      const { namespace, gpuTypesList, gpuType } = this.state

      // 加载配额数据
      if (namespace) {
        this.fetchQuotaUsage(namespace)
      }

      // 如果还没有选择GPU类型，设置为第一个
      if (!gpuType && gpuTypesList.length > 0) {
        this.setState({ gpuType: gpuTypesList[0].resource_name })
      }
    }
  }

  handleGpuCountChange = (value) => {
    this.setState({ gpuCount: value })
  }

  handleGpuMemoryChange = (value) => {
    this.setState({ gpuMemory: value })
  }

  handleGpuTypeChange = (e) => {
    this.setState({ gpuType: e.target.value })
  }

  handleExclusiveModeChange = (e) => {
    const exclusiveMode = e.target.value
    // 切换到独占模式时，清空显存设置
    if (exclusiveMode) {
      this.setState({ exclusiveMode, gpuMemory: 0 })
    } else {
      this.setState({ exclusiveMode })
    }
  }

  // 统一处理保存配置（创建或更新）
  handleSaveConfig = async () => {
    const { serviceId, gpuEnabled, gpuCount, gpuMemory, gpuType, exclusiveMode, regionName, configExists } = this.state

    // 如果禁用GPU，执行删除逻辑
    if (!gpuEnabled) {
      this.handleDelete()
      return
    }

    try {
      const data = {
        gpu_count: gpuCount,
        // 独占模式下显存设置为0，共享模式下使用用户设置的值
        gpu_memory: exclusiveMode ? 0 : (gpuMemory * 1024), // 转换为 MiB
        gpu_type: gpuType,
        exclusive_mode: exclusiveMode,
      }

      if (configExists) {
        // 更新配置
        data.updated_by = 'admin'
        const res = await updateComponentGpuConfig(regionName, serviceId, data)
        if (res) {
          message.success('GPU配置更新成功，组件更新后生效。')
        }
      } else {
        // 创建配置
        data.service_id = serviceId
        data.created_by = 'admin'
        const res = await createComponentGpuConfig(regionName, data)
        if (res) {
          message.success('GPU配置创建成功，组件更新后生效。')
          this.setState({ configExists: true })
        }
      }
    } catch (error) {
      console.error('保存GPU配置失败:', error)
      message.error('保存GPU配置失败')
    }
  }

  // 处理删除按钮点击
  handleDelete = () => {
    const { configExists, serviceId, regionName } = this.state

    // 如果配置不存在，直接重置状态
    if (!configExists) {
      this.setState({
        gpuEnabled: false,
        gpuCount: 0,
        gpuMemory: 0,
        componentMemoryUsed: 0,
        gpuType: '',
        exclusiveMode: false
      })
      return
    }

    // 如果配置存在，显示确认框
    Modal.confirm({
      title: '确认删除',
      content: '确定要删除该组件的 GPU 配置吗？',
      okText: '确定',
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteComponentGpuConfig(regionName, serviceId)
          message.success('GPU配置删除成功')
          // 重置为默认值
          this.setState({
            gpuEnabled: false,
            gpuCount: 0,
            gpuMemory: 0,
            componentMemoryUsed: 0,
            gpuType: '',
            exclusiveMode: false,
            configExists: false
          })
        } catch (error) {
          console.error('删除GPU配置失败:', error)
          message.error('删除GPU配置失败')
        }
      }
    })
  }

  render() {
    const {
      gpuEnabled,
      gpuCount,
      gpuMemory,
      componentMemoryUsed,
      gpuType,
      exclusiveMode,
      quotaStats,
      gpuTypesList,
      loading,
      quotaLoading,
      configLoading,
      hasQuotaLimit
    } = this.state

    const memoryAllocationRate = quotaStats.totalMemory > 0
      ? Math.round((quotaStats.allocatedMemory / quotaStats.totalMemory) * 100)
      : 0
    const componentMemoryAllocated = gpuCount > 0 ? gpuMemory * gpuCount : 0
    const componentMemoryUtilization = componentMemoryAllocated > 0
      ? Math.min(Math.round((componentMemoryUsed / componentMemoryAllocated) * 100), 100)
      : 0

    const getUtilizationColor = (utilization) => {
      if (utilization >= 90) return '#ff4d4f'
      if (utilization >= 70) return '#faad14'
      return '#52c41a'
    }

    return (
      <Spin spinning={loading}>
        <div className={styles.pageContainer}>
          {/* GPU 可视化配置 */}
          <Card
            title="GPU 资源配置"
            className={styles.configCard}
            loading={configLoading}
          >
            <Form layout="horizontal" labelCol={{ span: 6 }} wrapperCol={{ span: 14 }}>
              <Form.Item label="启用 GPU">
                <Radio.Group
                  value={gpuEnabled}
                  onChange={this.handleGpuEnabledChange}
                  buttonStyle="solid"
                >
                  <Radio.Button value={true}>启用</Radio.Button>
                  <Radio.Button value={false}>禁用</Radio.Button>
                </Radio.Group>
              </Form.Item>

              {/* 只在启用GPU时显示配置项 */}
              {gpuEnabled && (
                <>
                  <Form.Item label="GPU 类型">
                    <Radio.Group
                      value={gpuType}
                      onChange={this.handleGpuTypeChange}
                      style={{ width: '100%' }}
                    >
                      <Row gutter={[16, 16]}>
                        {gpuTypesList.map(type => {
                          const vendorConfig = getGpuVendorConfig(type.vendor_name)
                          const isSelected = gpuType === type.resource_name

                          return (
                            <Col key={type.resource_name} xs={12} sm={8} md={6}>
                              <Radio.Button
                                value={type.resource_name}
                                style={{
                                  width: '100%',
                                  height: '100px',
                                  padding: 0,
                                  border: isSelected ? `2px solid ${vendorConfig.color}` : '1px solid #d9d9d9',
                                  borderRadius: '8px',
                                  overflow: 'hidden'
                                }}
                              >
                                <div style={{
                                  display: 'flex',
                                  flexDirection: 'column',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  height: '100%',
                                  backgroundColor: isSelected ? vendorConfig.bgColor : '#fff',
                                  transition: 'all 0.3s'
                                }}>
                                  <div
                                    style={{
                                      marginBottom: '8px',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      height: '60px'
                                    }}
                                    dangerouslySetInnerHTML={{
                                      __html: getGpuVendorIcon(type.vendor_name, {
                                        width: 48,
                                        height: 48,
                                        color: vendorConfig.color
                                      })
                                    }}
                                  />
                                </div>
                              </Radio.Button>
                            </Col>
                          )
                        })}
                      </Row>
                    </Radio.Group>
                  </Form.Item>
                  <Form.Item label="GPU 卡数">
                    <InputNumber
                      value={gpuCount}
                      onChange={this.handleGpuCountChange}
                      style={{ width: '200px' }}
                      addonAfter="张"
                    />
                    {quotaStats.totalGpuCards > 0 && (
                      <div style={{ fontSize: '12px', color: '#999', marginTop: '4px' }}>
                        集群可用: {quotaStats.totalGpuCards} 张
                      </div>
                    )}
                  </Form.Item>

                  <Form.Item label="独占模式">
                    <Radio.Group
                      value={exclusiveMode}
                      onChange={this.handleExclusiveModeChange}
                      buttonStyle="solid"
                    >
                      <Radio.Button value={false}>共享模式</Radio.Button>
                      <Radio.Button value={true}>独占模式</Radio.Button>
                    </Radio.Group>
                    <div style={{ fontSize: '12px', color: '#999', marginTop: '4px' }}>
                      {exclusiveMode ? '独占整张GPU卡，不限制显存' : '共享GPU卡，限制显存使用'}
                    </div>
                  </Form.Item>

                  <Form.Item label="GPU 显存数">
                    <InputNumber
                      step={0.1}
                      precision={1}
                      value={gpuMemory}
                      onChange={this.handleGpuMemoryChange}
                      disabled={exclusiveMode}
                      style={{ width: '200px' }}
                      addonAfter="GB"
                    />
                    {!exclusiveMode && quotaStats.totalMemory > 0 && (
                      <div style={{ fontSize: '12px', color: '#999', marginTop: '4px' }}>
                        {hasQuotaLimit ? `配额限制: ${quotaStats.totalMemory} GB` : `集群可用: ${quotaStats.totalMemory} GB`}
                      </div>
                    )}
                    {exclusiveMode && (
                      <div style={{ fontSize: '12px', color: '#999', marginTop: '4px' }}>
                        独占模式下不限制显存
                      </div>
                    )}
                  </Form.Item>


                </>
              )}

              {/* 保存按钮 - 只在启用GPU时显示 */}
              {gpuEnabled && (
                <Form.Item wrapperCol={{ span: 14, offset: 6 }}>
                  <Button
                    type="primary"
                    onClick={this.handleSaveConfig}
                    style={{ marginRight: 8 }}
                  >
                    保存配置
                  </Button>
                </Form.Item>
              )}
            </Form>
          </Card>

          {/* GPU 资源情况 - 只在 GPU 启用时显示 */}
          {gpuEnabled && (
            <>
              <Divider />
              <Card
                title="GPU 资源情况"
                className={styles.quotaCard}
                loading={quotaLoading}
              >
                {quotaStats.totalGpuCards === 0 && quotaStats.totalMemory === 0 ? (
                  <div style={{ textAlign: 'center', padding: '40px 0', color: '#999' }}>
                    暂无GPU资源数据
                  </div>
                ) : (
                  <>
                    {!hasQuotaLimit && (
                      <div style={{
                        padding: '12px 16px',
                        marginBottom: '16px',
                        background: '#e6f7ff',
                        border: '1px solid #91d5ff',
                        borderRadius: '4px',
                        color: '#0050b3',
                        fontSize: '14px'
                      }}>
                        <strong>提示：</strong>当前团队未设置GPU配额限制，默认不进行资源限制，可使用集群所有可用GPU资源。
                      </div>
                    )}
                    <Row gutter={[24, 24]}>
                      <Col xs={24} lg={8}>
                        <div className={styles.quotaItem}>
                          <div className={styles.quotaHeader}>
                            <h3 className={styles.quotaTitle}>集群GPU卡总数</h3>
                            <div className={styles.quotaValue}>
                              <span className={styles.total}>{quotaStats.totalGpuCards}</span>
                              <span className={styles.unit}>张</span>
                            </div>
                          </div>
                          <div className={styles.quotaFooter}>
                            <span style={{ color: '#52c41a', fontSize: '14px' }}>
                              集群可用GPU卡数
                            </span>
                          </div>
                        </div>
                      </Col>

                      <Col xs={24} lg={8}>
                        <div className={styles.quotaItem}>
                          <div className={styles.quotaHeader}>
                            <h3 className={styles.quotaTitle}>
                              {hasQuotaLimit ? 'GPU 显存配额' : '集群GPU总显存'}
                            </h3>
                            <div className={styles.quotaValue}>
                              {hasQuotaLimit ? (
                                <>
                                  <span className={styles.used}>{quotaStats.allocatedMemory}</span>
                                  <span className={styles.separator}>/</span>
                                </>
                              ) : null}
                              <span className={styles.total}>{quotaStats.totalMemory}</span>
                              <span className={styles.unit}>GB</span>
                            </div>
                          </div>
                          {hasQuotaLimit && (
                            <>
                              <Progress
                                percent={memoryAllocationRate}
                                strokeColor={getUtilizationColor(memoryAllocationRate)}
                                strokeWidth={12}
                                format={(percent) => `${percent}%`}
                              />
                              <div className={styles.quotaFooter}>
                                <span>剩余可分配: {quotaStats.totalMemory - quotaStats.allocatedMemory} GB</span>
                                <span style={{ color: getUtilizationColor(memoryAllocationRate) }}>
                                  分配率: {memoryAllocationRate}%
                                </span>
                              </div>
                            </>
                          )}
                          {!hasQuotaLimit && (
                            <div className={styles.quotaFooter}>
                              <span style={{ color: '#52c41a', fontSize: '14px' }}>
                                无限制，可自由使用
                              </span>
                            </div>
                          )}
                        </div>
                      </Col>

                      <Col xs={24} lg={8}>
                        <div className={styles.quotaItem}>
                          <div className={styles.quotaHeader}>
                            <h3 className={styles.quotaTitle}>当前组件显存占用</h3>
                            <div className={styles.quotaValue}>
                              <span className={styles.used}>{componentMemoryUsed}</span>
                              <span className={styles.unit}>GB</span>
                            </div>
                          </div>
                          {!exclusiveMode && componentMemoryAllocated > 0 ? (
                            <>
                              <Progress
                                percent={componentMemoryUtilization}
                                strokeColor={getUtilizationColor(componentMemoryUtilization)}
                                strokeWidth={12}
                                format={(percent) => `${percent}%`}
                              />
                              <div className={styles.quotaFooter}>
                                <span>已分配: {componentMemoryAllocated} GB</span>
                                <span style={{ color: getUtilizationColor(componentMemoryUtilization) }}>
                                  占用率: {componentMemoryUtilization}%
                                </span>
                              </div>
                            </>
                          ) : (
                            <div className={styles.quotaFooter}>
                              <span style={{ color: '#8c8c8c', fontSize: '14px' }}>
                                {exclusiveMode ? '独占模式不限制显存' : '暂无显存分配'}
                              </span>
                            </div>
                          )}
                        </div>
                      </Col>
                    </Row>
                  </>
                )}
              </Card>
            </>
          )}
        </div>
      </Spin>
    )
  }
}
