/* eslint-disable camelcase */
/* eslint-disable no-param-reassign */
/* eslint-disable react/sort-comp */
/* eslint-disable no-underscore-dangle */
import {
    Tabs,
    Button,
    Select
} from 'antd';
import React, { PureComponent } from 'react';
import Sankey from '../../components/ObservabilitySankey';
import Error from './component/error';
import Loading from './component/loading';
import styles from "./index.less";

const { TabPane } = Tabs;

export default class EnterpriseClusters extends PureComponent {
    constructor(props) {
        super(props);
        this.latestObservabilityRegion = null;
        this.state = {
            clusters: [],
            overviewData: false,
            performanceOverview: false,
            colonyCount: null,
            resourceOverview: null,
            teamList: [],
            regionName: null,
            token: null,
            isOverview: true,
            isFlowFullScreen: false,
            isResourceOverviewLoading: false,
            isResourceOverviewLoaded: false, // 标记资源分析是否已加载
            currentResourceType: 'resource_over_view',
            observabilityUrl: null,
            currentMonitorPage: 'cluster-overview'
        };
    }
    componentDidMount() {
        this.fetchInfoToken()
        this.handleLoadEnterpriseClusters()
        // 监听ESC键退出全屏
        document.addEventListener('keydown', this.handleKeyDown)
    }

    componentWillUnmount() {
        // 清理事件监听器
        document.removeEventListener('keydown', this.handleKeyDown)
        // 恢复页面滚动
        document.body.style.overflow = 'auto'
    }

    // 处理键盘事件
    handleKeyDown = (event) => {
        if (event.key === 'Escape' && this.state.isFlowFullScreen) {
            document.body.style.overflow = 'auto'
            this.setState({ isFlowFullScreen: false })
        }
    }
    // 获取token
    fetchInfoToken = () => {
        const { dispatch } = this.props;
        dispatch({
            type: 'teamControl/fetchToken',
            payload: {
                team_name: 'default',
                tokenNode: 'observability'
            },
            callback: res => {
                if (res && res.status_code == 200) {
                    const token = res.bean.access_key || false
                    this.handleObservabilityOverview(token)
                    this.handlePerformanceOverview(token)
                    this.handleLoadEnterpriseClusters()
                    this.setState({
                        token
                    })
                }
            }
        })
    }
    // 团队、应用、实例数量
    handleObservabilityOverview = (token) => {
        const {
            dispatch,
        } = this.props;
        dispatch({
            type: 'region/fetchObservabilityOverview',
            payload: {
                token
            },
            callback: res => {
                this.setState({
                    overviewData: res.response_data
                })
            }
        })
    }
    // CPU、内存、磁盘数据
    handlePerformanceOverview = (token) => {
        const {
            dispatch,
        } = this.props;
        dispatch({
            type: 'region/fetchPerformanceOverview',
            payload: {
                token
            },
            callback: res => {
                this.setState({
                    performanceOverview: res.response_data
                })
            }
        })
    }
    changeResourceOverview = (value) => {
        this.setState({
            isResourceOverviewLoading: true,
            currentResourceType: value
        });
        this.handleResourceOverview(this.state.token, value)
    }
    // 网关访问量排行数据 桑基图
    handleResourceOverview = (token, type) => {
        const {
            dispatch,
        } = this.props;
        dispatch({
            type: 'region/fetchResourceOverview',
            payload: {
                token,
                type
            },
            callback: res => {
                this.setState({
                    resourceOverview: res.response_data,
                    isOverview: true,
                    isResourceOverviewLoading: false,
                    isResourceOverviewLoaded: true
                })
            },
            handleError: err => {
                if (err) {
                    this.setState({
                        isOverview: false,
                        isResourceOverviewLoading: false
                    })
                }
            }
        })
    }
    // 获取企业的集群信息
    handleLoadEnterpriseClusters = () => {
        const {
            dispatch,
            baseInfo: {
                currentUser: {
                    enterprise_id
                }
            }
        } = this.props;
        dispatch({
            type: 'region/fetchEnterpriseClusters',
            payload: {
                enterprise_id: enterprise_id
            },
            callback: res => {
                if (res && res.list.length) {
                    const clusters = [];
                    res.list.map((item, index) => {
                        item.key = `cluster${index}`;
                        clusters.push(item);
                    });
                    this.setState({
                        clusters,
                        colonyCount: clusters.length,
                        regionName: clusters[0].region_name
                    });
                    this.handleEnterprisePluginUrl(clusters[0].region_name)
                }
            }
        });
    };
    // 企业级插件列表
    handleEnterprisePluginUrl = (regionName) => {
        this.latestObservabilityRegion = regionName;
        this.setState({
            observabilityUrl: null
        });
        const {
            dispatch,
            baseInfo: {
                currentUser: {
                    enterprise_id
                }
            }
        } = this.props;
        dispatch({
            type: 'global/getPluginList',
            payload: {
                enterprise_id: enterprise_id,
                region_name: regionName
            },
            callback: res => {
                if (this.latestObservabilityRegion !== regionName) {
                    return;
                }
                const observabilityPlugin = (res.list || []).find(item => item.name == 'rainbond-observability');
                this.setState({
                    observabilityUrl: observabilityPlugin
                        ? `${window.location.origin}/console/regions/${regionName}/proxy/plugins/${observabilityPlugin.name}/`
                        : null
                })
            }
        })
    }
    onTabChange = (value) => {
        this.setState({
            regionName: value
        })
        // 切换到资源分析 tab 时，首次加载资源分析数据
        if (value === 'flow_monitor') {
            const { token, isResourceOverviewLoaded, currentResourceType } = this.state
            if (!isResourceOverviewLoaded && token) {
                this.setState({ isResourceOverviewLoading: true })
                this.handleResourceOverview(token, currentResourceType)
            }
        } else {
            // 只有当切换到集群 tab 时才获取插件列表
            this.handleEnterprisePluginUrl(value)
        }
    }

    // 切换监控页面
    handleMonitorPageChange = (value) => {
        this.setState({
            currentMonitorPage: value
        })
    }

    // 隐藏 iframe 中的 sidemenu
    handleIframeLoad = (e) => {
        const iframe = e.target
        try {
            const iframeDoc = iframe.contentDocument || iframe.contentWindow.document
            const style = iframeDoc.createElement('style')
            style.textContent = '.sidemenu { display: none !important; }'
            iframeDoc.head.appendChild(style)
        } catch (err) {
            console.warn('无法访问 iframe 内容:', err)
        }
        // 样式注入完成后再显示 iframe
        iframe.style.opacity = '1'
    }

    // 切换流量图全屏状态
    toggleFlowFullScreen = () => {
        this.setState(prevState => {
            const newFullScreenState = !prevState.isFlowFullScreen
            // 控制页面滚动
            if (newFullScreenState) {
                document.body.style.overflow = 'hidden'
            } else {
                document.body.style.overflow = 'auto'
            }
            return { isFlowFullScreen: newFullScreenState }
        }, () => {
            // 全屏状态切换后，延迟触发window resize事件确保图表正确渲染
            if (this.state.isFlowFullScreen) {
                setTimeout(() => {
                    window.dispatchEvent(new Event('resize'))
                }, 200)
            }
        })
    }
    render() {
        const { formatMessage } = this.props;
        const {
            clusters,
            colonyCount,
            overviewData,
            performanceOverview,
            resourceOverview,
            isOverview,
            isFlowFullScreen,
            regionName,
            observabilityUrl,
            currentMonitorPage
        } = this.state;
        const cpu_use_sum = performanceOverview.cpu_use_sum; //cpu
        const memory_use_sum = Math.round(performanceOverview.memory_use_sum / 1024); //内存
        const disk_use_sum = parseInt(performanceOverview.disk_use_sum); //磁盘

        // 监控页面配置
        const monitorPages = [
            { key: 'cluster-overview', name: '集群概览', path: 'd/cluster-overview/ji-qun-jian-kong-gai-lan?orgId=1&refresh=1m' },
            { key: 'ns-overview', name: '团队监控', path: 'd/ns-overview/ji-qun-namespacegai-lan?orgId=1&refresh=1m' },
            { key: 'node-overview', name: '节点监控', path: 'd/node-overview/ji-qun-jie-dian-jian-kong-xiang-qing?orgId=1&refresh=1m' },
            { key: 'node-resources-top', name: '节点性能', path: 'd/node-resources-top/ji-qun-jie-dian-xing-neng-topnjian-kong?orgId=1&refresh=1m' },
            { key: 'pod', name: 'Pod监控', path: 'd/pod/podjian-kong?orgId=1&refresh=1m' },
            { key: 'pod-top', name: 'Pod性能', path: 'd/pod-top/podxing-neng-topjian-kong?orgId=1&refresh=1m' },
            { key: 'daemonset', name: '守护进程监控', path: 'd/daemonset/shou-hu-jin-cheng-ji-ying-yong-jian-kong?orgId=1&refresh=1m' },
            { key: 'workload', name: '工作负载监控', path: 'd/workload/gong-zuo-fu-zai-jian-kong-gai-lan?orgId=1&refresh=1m' },
            { key: 'deployment', name: '无状态应用监控', path: 'd/deployment/wu-zhuang-tai-ying-yong-jian-kong?orgId=1&refresh=1m' },
            { key: 'statefulset', name: '有状态应用监控', path: 'd/statefulset/you-zhuang-tai-ying-yong-jian-kong?orgId=1&refresh=1m' },
        ];

        return (
            <>
                <div className={styles.observe}>
                    {/* 平台概览 */}
                    <div className={styles.overview} style={{ display: 'flex', flexDirection: 'row', flexWrap: 'nowrap' }}>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{colonyCount || 0}</div>
                            <div className={styles.overview_label}>
                                {formatMessage({ id: 'monitarEnterprise.overview.title.region' })}
                            </div>
                        </div>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{cpu_use_sum || 0}</div>
                            <div className={styles.overview_label}>CPU {formatMessage({ id: 'monitarEnterprise.unit.core' })}</div>
                        </div>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{overviewData.teams || 0}</div>
                            <div className={styles.overview_label}>
                                {formatMessage({ id: 'monitarEnterprise.overview.title.team' })}(个)
                            </div>
                        </div>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{memory_use_sum || 0}</div>
                            <div className={styles.overview_label}>
                                {formatMessage({ id: 'monitarEnterprise.overview.title.memory' })} (GB)
                            </div>
                        </div>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{overviewData.apps || 0}</div>
                            <div className={styles.overview_label}>
                                {formatMessage({ id: 'monitarEnterprise.overview.title.app' })}(个)
                            </div>
                        </div>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{disk_use_sum || 0}</div>
                            <div className={styles.overview_label}>
                                {formatMessage({ id: 'monitarEnterprise.overview.title.disk' })} (GB)
                            </div>
                        </div>
                        <div className={styles.overview_item} id="border-color" style={{ flex: 1 }}>
                            <div className={styles.overview_value}>{overviewData.instances || 0}</div>
                            <div className={styles.overview_label}>
                                {formatMessage({ id: 'monitarEnterprise.overview.title.livingExample' })}(个)
                            </div>
                        </div>
                    </div>

                    {/* 全屏显示 */}
                    {isFlowFullScreen && (
                        <div className={styles.fullscreen_overlay}>
                            <div className={styles.fullscreen_background} onClick={this.toggleFlowFullScreen}></div>
                            <div className={styles.fullscreen_content}>
                                <div className={styles.fullscreen_header}>
                                    <h3 className={styles.fullscreen_title}>{formatMessage({ id: 'monitarEnterprise.title.flow' })}</h3>
                                    <button
                                        className={styles.fullscreen_close}
                                        onClick={this.toggleFlowFullScreen}
                                    >
                                        <svg viewBox="0 0 1024 1024" width="24" height="24">
                                            <path d="M563.8 512l262.5-312.9c4.4-5.2.7-13.1-6.1-13.1h-79.8c-4.7 0-9.2 2.1-12.3 5.7L511.6 449.8 295.1 191.7c-3.1-3.6-7.6-5.7-12.3-5.7H203c-6.8 0-10.5 7.9-6.1 13.1L459.4 512 196.9 824.9A7.95 7.95 0 0 0 203 838h79.8c4.7 0 9.2-2.1 12.3-5.7l216.5-258.1 216.5 258.1c3.1 3.6 7.6 5.7 12.3 5.7h79.8c6.8 0 10.5-7.9 6.1-13.1L563.8 512z" fill="#fff" />
                                        </svg>
                                    </button>
                                </div>
                                <div className={styles.fullscreen_chart}>
                                    {this.state.isResourceOverviewLoading || !this.state.isResourceOverviewLoaded ? (
                                        <div style={{
                                            display: 'flex',
                                            flexDirection: 'column',
                                            justifyContent: 'center',
                                            alignItems: 'center',
                                            height: '100%',
                                            minHeight: '600px'
                                        }}>
                                            <Loading />
                                            <div style={{ marginTop: 16, color: '#fff', fontSize: 14 }}>
                                                {formatMessage({ id: 'monitarEnterprise.loading.resourceAnalysis' }) || '正在加载资源分析数据...'}
                                            </div>
                                        </div>
                                    ) : resourceOverview && resourceOverview.length != 0 ? (
                                        <Sankey
                                            key="fullscreen-sankey"
                                            value={resourceOverview[0]}
                                            formatMessage={formatMessage}
                                            isFullScreen={true}
                                            dataType={this.state.currentResourceType}
                                        />
                                    ) : null}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* 集群详情 */}
                    {clusters.length > 0 && (
                        <Tabs
                            activeKey={regionName || clusters[0].region_name}
                            onChange={this.onTabChange}
                            className={styles.cluster_tabs}
                        >
                            {clusters.map((item) => {
                                const {
                                    region_alias,
                                    region_name
                                } = item
                                return (
                                    <TabPane tab={region_alias} key={region_name} style={{ padding: '12px' }}>
                                        {/* 监控页面选择器 */}
                                        <Tabs
                                            type="card"
                                            activeKey={currentMonitorPage}
                                            onChange={this.handleMonitorPageChange}
                                            className={styles.monitor_page_tabs}
                                        >
                                            {monitorPages.map(page => (
                                                <TabPane tab={page.name} key={page.key} style={{ padding: 0 }}>
                                                    {console.log(`src===+++++++${observabilityUrl}${page.path}`)}
                                                    {/* iframe 展示区 */}
                                                    {regionName === region_name && observabilityUrl ? (
                                                        <iframe
                                                            id={`iframe-${region_name}-${page.key}`}
                                                            key={`${region_name}-${page.key}-${observabilityUrl}`}
                                                            src={`${observabilityUrl}${page.path}`}
                                                            style={{
                                                                width: '100%',
                                                                height: 'calc(100vh - 100px)',
                                                                border: 'none',
                                                                opacity: 0,
                                                                transition: 'opacity 0.2s ease-in'
                                                            }}
                                                            title={page.name}
                                                            onLoad={this.handleIframeLoad}
                                                        />
                                                    ) : (
                                                        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '400px' }}>
                                                            <span>暂无可观测性服务</span>
                                                        </div>
                                                    )}
                                                </TabPane>
                                            ))}
                                        </Tabs>

                                    </TabPane>
                                )
                            })}
                            <TabPane tab="资源分析" key="flow_monitor" style={{ padding: 12, position: 'relative', minHeight: 'calc(100vh - 300px)' }}>
                                <div style={{ position: 'absolute', top: 12, left: 12, zIndex: 10 }}>
                                    <Select
                                        defaultValue="resource_over_view"
                                        style={{ width: 120 }}
                                        onChange={this.changeResourceOverview}
                                        options={[
                                            { value: 'resource_over_view', label: '流量分析' },
                                            { value: 'component_memory_overview', label: '内存分析' },
                                        ]}
                                    />
                                </div>
                                <div style={{ position: 'absolute', top: 12, right: 12, zIndex: 10 }}>
                                    <Button onClick={this.toggleFlowFullScreen}>全屏</Button>
                                </div>
                                {this.state.isResourceOverviewLoading || !this.state.isResourceOverviewLoaded ? (
                                    <div style={{
                                        display: 'flex',
                                        flexDirection: 'column',
                                        justifyContent: 'center',
                                        alignItems: 'center',
                                        height: 'calc(100vh - 350px)',
                                        minHeight: '400px'
                                    }}>
                                        <Loading />
                                        <div style={{ marginTop: 16, color: '#666', fontSize: 14 }}>
                                            {formatMessage({ id: 'monitarEnterprise.loading.resourceAnalysis' }) || '正在加载资源分析数据...'}
                                        </div>
                                    </div>
                                ) : isOverview ? (
                                    resourceOverview && resourceOverview.length != 0 ? (
                                        <div style={{ paddingTop: '40px' }}>
                                            <Sankey
                                                key="normal-sankey"
                                                value={resourceOverview[0]}
                                                formatMessage={formatMessage}
                                                isFullScreen={false}
                                                dataType={this.state.currentResourceType}
                                            />
                                        </div>
                                    ) : (
                                        <div style={{
                                            display: 'flex',
                                            justifyContent: 'center',
                                            alignItems: 'center',
                                            height: 'calc(100vh - 350px)',
                                            minHeight: '400px',
                                            color: '#999'
                                        }}>
                                            暂无数据
                                        </div>
                                    )
                                ) : (
                                    <Error swidth={80} sheight={80} desc={formatMessage({ id: 'monitarEnterprise.error.desc.notData' })} top={180} />
                                )}
                            </TabPane>
                        </Tabs>
                    )}
                </div>
            </>
        );
    }
}
