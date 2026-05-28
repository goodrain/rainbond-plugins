import React, { Component, Fragment } from 'react'
import {
  Alert,
  Button,
  Card,
  DatePicker,
  Empty,
  Spin,
  Typography,
} from 'antd'
import { HddOutlined, ReloadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import intl from 'react-intl-universal'
import { fetchVMMonitorRange } from '../../api'
import styles from './index.less'

const { RangePicker } = DatePicker
const { Text } = Typography

const DEFAULT_RANGE_HOURS = 1
const CHART_WIDTH = 620
const CHART_HEIGHT = 240
const CHART_PADDING = {
  top: 16,
  right: 18,
  bottom: 34,
  left: 56,
}
const SERIES_COLORS = ['#1677ff', '#13c2c2', '#52c41a', '#fa8c16', '#eb2f96', '#722ed1']

const DISK_USAGE_PERCENT_METRIC = { key: 'filesystem_usage_percent', titleKey: 'monitor.card.disk' }
const DISK_USED_BYTES_METRIC = { key: 'filesystem_used_bytes', titleKey: 'monitor.card.filesystemUsedBytes' }

const MONITOR_METRICS = [
  { key: 'cpu_usage', titleKey: 'monitor.card.cpu' },
  { key: 'memory_used', titleKey: 'monitor.card.memory' },
  { key: 'storage_read_bytes', titleKey: 'monitor.card.storageReadBytes' },
  { key: 'storage_write_bytes', titleKey: 'monitor.card.storageWriteBytes' },
  { key: 'storage_read_iops', titleKey: 'monitor.card.storageReadIops' },
  { key: 'storage_write_iops', titleKey: 'monitor.card.storageWriteIops' },
  { key: 'network_receive', titleKey: 'monitor.card.networkReceive' },
  { key: 'network_transmit', titleKey: 'monitor.card.networkTransmit' },
]

const getHashParts = () => {
  const hash = window.location.hash || ''
  const [pathPart, queryPart = ''] = hash.split('?')
  return {
    pathPart,
    searchParams: new URLSearchParams(queryPart),
  }
}

const getTeamNameFromHash = () => {
  const { pathPart } = getHashParts()
  const match = pathPart.match(/\/team\/([^/]+)\/region\/([^/]+)/)
  return match ? match[1] : ''
}

const getRegionNameFromHash = () => {
  const { pathPart } = getHashParts()
  const match = pathPart.match(/\/team\/([^/]+)\/region\/([^/]+)/)
  return match ? match[2] : ''
}

const getComponentAliasFromHash = () => {
  const { searchParams } = getHashParts()
  return searchParams.get('componentID') || ''
}

const buildContext = props => {
  const { baseInfo = {} } = props || {}
  return {
    teamName:
      baseInfo?.globalUtile?.getCurrTeamName?.() ||
      props?.team_name ||
      getTeamNameFromHash(),
    regionName:
      baseInfo?.region_name ||
      baseInfo?.globalUtile?.getCurrRegionName?.() ||
      props?.region_name ||
      getRegionNameFromHash(),
    serviceAlias:
      props?.service_alias ||
      props?.appAlias ||
      props?.componentID ||
      getComponentAliasFromHash(),
    method:
      props?.method ||
      baseInfo?.extend_method ||
      props?.appDetail?.service?.extend_method ||
      '',
  }
}

const formatBytes = value => {
  const number = Number(value || 0)
  const abs = Math.abs(number)
  if (abs >= 1024 * 1024 * 1024) {
    return `${(number / (1024 * 1024 * 1024)).toFixed(2)}GB`
  }
  if (abs >= 1024 * 1024) {
    return `${(number / (1024 * 1024)).toFixed(2)}MB`
  }
  if (abs >= 1024) {
    return `${(number / 1024).toFixed(2)}KB`
  }
  return `${number.toFixed(2)}B`
}

const formatDisplayValue = (value, metricKey, unit) => {
  if (metricKey === 'filesystem_usage_percent') {
    return `${Number(value || 0).toFixed(2)}%`
  }
  if (unit === 'bytes' || unit === 'B/s') {
    const suffix = unit === 'B/s' ? '/s' : ''
    const formatted = formatBytes(value)
    return suffix ? formatted.replace(/B$|KB$|MB$|GB$/, match => `${match}${suffix}`) : formatted
  }
  if (unit === 'ops/s') {
    return `${Number(value || 0).toFixed(2)} ops/s`
  }
  if (unit === 'cores') {
    return `${Number(value || 0).toFixed(3)}`
  }
  return `${Number(value || 0).toFixed(2)}${unit ? ` ${unit}` : ''}`
}

const buildSeriesName = series => {
  return series?.name || intl.get('monitor.series.default')
}

const flattenPoints = series => {
  return (series || []).reduce((accumulator, item) => {
    return accumulator.concat((item.points || []).map(point => ({ time: point[0], value: point[1] })))
  }, [])
}

const buildChartGeometry = series => {
  const allPoints = flattenPoints(series)
  if (!allPoints.length) {
    return null
  }

  const minX = Math.min(...allPoints.map(item => item.time))
  const maxX = Math.max(...allPoints.map(item => item.time))
  let minY = Math.min(...allPoints.map(item => item.value))
  let maxY = Math.max(...allPoints.map(item => item.value))

  if (minY === maxY) {
    const padding = minY === 0 ? 1 : Math.abs(minY) * 0.1
    minY -= padding
    maxY += padding
  }

  const usableWidth = CHART_WIDTH - CHART_PADDING.left - CHART_PADDING.right
  const usableHeight = CHART_HEIGHT - CHART_PADDING.top - CHART_PADDING.bottom

  const scaleX = value => {
    if (maxX === minX) {
      return CHART_PADDING.left + usableWidth / 2
    }
    return CHART_PADDING.left + ((value - minX) / (maxX - minX)) * usableWidth
  }

  const scaleY = value => {
    return CHART_PADDING.top + usableHeight - ((value - minY) / (maxY - minY)) * usableHeight
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    usableWidth,
    usableHeight,
    scaleX,
    scaleY,
  }
}

const buildPath = (points, geometry) => {
  if (!geometry || !points.length) {
    return ''
  }
  const ordered = [...points].sort((left, right) => left[0] - right[0])
  return ordered
    .map((point, index) => {
      const x = geometry.scaleX(point[0])
      const y = geometry.scaleY(point[1])
      return `${index === 0 ? 'M' : 'L'} ${x} ${y}`
    })
    .join(' ')
}

const getLatestPointValue = series => {
  const points = [...(series?.points || [])].sort((left, right) => left[0] - right[0])
  const latestPoint = points[points.length - 1]
  return latestPoint ? Number(latestPoint[1] || 0) : null
}

const buildLatestValueMap = series => {
  return (series || []).reduce((map, item) => {
    map[buildSeriesName(item)] = getLatestPointValue(item)
    return map
  }, {})
}

const ChartLegend = ({ series = [] }) => {
  if (series.length <= 1) {
    return null
  }

  return (
    <div className={styles.legend}>
      {series.map((item, index) => (
        <div className={styles.legendItem} key={`${item.name}-${index}`}>
          <span
            className={styles.legendDot}
            style={{ backgroundColor: SERIES_COLORS[index % SERIES_COLORS.length] }}
          />
          <span className={styles.legendText}>{buildSeriesName(item)}</span>
        </div>
      ))}
    </div>
  )
}

const SimpleLineChart = ({ metricKey, unit, series = [] }) => {
  const geometry = buildChartGeometry(series)
  if (!geometry) {
    return (
      <div className={styles.chartEmpty}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get('monitor.empty.card')} />
      </div>
    )
  }

  const xTicks = [geometry.minX, (geometry.minX + geometry.maxX) / 2, geometry.maxX]
  const yTicks = [geometry.maxY, (geometry.maxY + geometry.minY) / 2, geometry.minY]

  return (
    <div className={styles.chartShell}>
      <ChartLegend series={series} />
      <svg
        className={styles.chartSvg}
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
      >
        {[0, 1, 2].map(index => {
          const y = CHART_PADDING.top + (geometry.usableHeight / 2) * index
          return (
            <g key={`grid-${index}`}>
              <line
                className={styles.gridLine}
                x1={CHART_PADDING.left}
                x2={CHART_WIDTH - CHART_PADDING.right}
                y1={y}
                y2={y}
              />
              <text className={styles.axisLabel} x={CHART_PADDING.left - 8} y={y + 4} textAnchor="end">
                {formatDisplayValue(yTicks[index], metricKey, unit)}
              </text>
            </g>
          )
        })}

        <line
          className={styles.axisLine}
          x1={CHART_PADDING.left}
          x2={CHART_WIDTH - CHART_PADDING.right}
          y1={CHART_HEIGHT - CHART_PADDING.bottom}
          y2={CHART_HEIGHT - CHART_PADDING.bottom}
        />

        {series.map((item, index) => {
          const ordered = [...(item.points || [])].sort((left, right) => left[0] - right[0])
          const color = SERIES_COLORS[index % SERIES_COLORS.length]
          const path = buildPath(ordered, geometry)
          const lastPoint = ordered[ordered.length - 1]
          return (
            <g key={`${item.name}-${index}`}>
              <path className={styles.seriesPath} d={path} stroke={color} />
              {lastPoint && (
                <circle
                  className={styles.seriesDot}
                  cx={geometry.scaleX(lastPoint[0])}
                  cy={geometry.scaleY(lastPoint[1])}
                  r="3"
                  fill={color}
                />
              )}
            </g>
          )
        })}

        {xTicks.map((tick, index) => {
          const x = geometry.scaleX(tick)
          return (
            <text
              className={styles.axisLabel}
              key={`x-${index}`}
              x={x}
              y={CHART_HEIGHT - 10}
              textAnchor={index === 0 ? 'start' : index === 2 ? 'end' : 'middle'}
            >
              {dayjs.unix(Math.floor(tick)).format('HH:mm')}
            </text>
          )
        })}
      </svg>
    </div>
  )
}

const MonitorCard = ({ metricKey, title, state, onRefresh }) => {
  const extra = (
    <Button type="link" size="small" onClick={() => onRefresh(metricKey)} icon={<ReloadOutlined />}>
      {intl.get('monitor.action.cardRefresh')}
    </Button>
  )

  return (
    <Card className={styles.chartCard} title={title} extra={extra}>
      {state?.loading ? (
        <div className={styles.chartLoading}>
          <Spin />
        </div>
      ) : state?.error ? (
        <div className={styles.chartError}>
          <Alert type="error" showIcon message={state.error} />
        </div>
      ) : (
        <SimpleLineChart metricKey={metricKey} unit={state?.unit || ''} series={state?.series || []} />
      )}
    </Card>
  )
}

const DiskUsageBars = ({ percentSeries = [], usedSeries = [] }) => {
  const percentMap = buildLatestValueMap(percentSeries)
  const usedMap = buildLatestValueMap(usedSeries)
  const diskNames = Array.from(
    new Set([
      ...percentSeries.map(item => buildSeriesName(item)),
      ...usedSeries.map(item => buildSeriesName(item)),
    ])
  )
  const bars = diskNames
    .map(name => ({
      name,
      percent: percentMap[name],
      used: usedMap[name],
    }))
    .filter(item => item.percent !== null || item.used !== null)

  if (!bars.length) {
    return (
      <div className={styles.diskEmpty}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get('monitor.empty.card')} />
      </div>
    )
  }

  return (
    <div className={styles.diskBars}>
      {bars.map(item => {
        const hasPercent = item.percent !== null && item.percent !== undefined
        const displayValue = hasPercent ? Math.max(0, Math.min(100, item.percent)) : 0
        return (
          <div className={styles.diskBarRow} key={item.name}>
            <div className={styles.diskBarHeader}>
              <div className={styles.diskBarTitle}>
                <span className={styles.diskBarIcon}><HddOutlined /></span>
                <Text className={styles.diskBarName}>{item.name}</Text>
              </div>
              <div className={styles.diskBarStats}>
                <Text className={styles.diskBarUsed}>
                  {item.used !== null && item.used !== undefined
                    ? formatDisplayValue(item.used, 'filesystem_used_bytes', 'bytes')
                    : intl.get('monitor.disk.unknown')}
                </Text>
                <Text className={styles.diskBarPercent}>
                  {hasPercent
                    ? formatDisplayValue(item.percent, 'filesystem_usage_percent', '%')
                    : intl.get('monitor.disk.unknown')}
                </Text>
              </div>
            </div>
            <div className={styles.diskBarTrack}>
              <div className={styles.diskBarFill} style={{ width: `${displayValue}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

const DiskUsageCard = ({ percentState, usedState, onRefresh }) => {
  const extra = (
    <Button
      type="link"
      size="small"
      onClick={onRefresh}
      icon={<ReloadOutlined />}
    >
      {intl.get('monitor.action.cardRefresh')}
    </Button>
  )

  return (
    <Card className={styles.diskCard} title={intl.get(DISK_USAGE_PERCENT_METRIC.titleKey)} extra={extra}>
      {percentState?.loading || usedState?.loading ? (
        <div className={styles.diskLoading}>
          <Spin />
        </div>
      ) : (percentState?.error || usedState?.error) &&
        !(percentState?.series || []).length &&
        !(usedState?.series || []).length ? (
        <div className={styles.diskError}>
          <Alert type="error" showIcon message={percentState?.error || usedState?.error} />
        </div>
      ) : (
        <DiskUsageBars
          percentSeries={percentState?.series || []}
          usedSeries={usedState?.series || []}
        />
      )}
    </Card>
  )
}

export default class index extends Component {
  constructor(props) {
    super(props)
    this.state = {
      range: [dayjs().subtract(DEFAULT_RANGE_HOURS, 'hour'), dayjs()],
      chartState: {},
    }
  }

  componentDidMount() {
    if (this.canQueryCurrentContext()) {
      this.loadMetrics()
    }
  }

  componentDidUpdate(prevProps) {
    const prevContext = buildContext(prevProps)
    const nextContext = buildContext(this.props)
    if (
      prevContext.serviceAlias !== nextContext.serviceAlias ||
      prevContext.method !== nextContext.method
    ) {
      this.setState({ chartState: {} }, () => {
        if (this.canQueryCurrentContext()) {
          this.loadMetrics()
        }
      })
      return
    }
  }

  getContext = () => buildContext(this.props)

  canQueryCurrentContext = () => {
    const context = this.getContext()
    return !!context.serviceAlias && (!context.method || context.method === 'vm')
  }

  getErrorText = error => {
    const rawMessage = error?.response?.data?.message || error?.message || ''
    return rawMessage || intl.get('monitor.error.generic')
  }

  getStep = () => {
    const [start, end] = this.state.range
    const seconds = Math.max(1, end.unix() - start.unix())
    return `${Math.max(15, Math.ceil(seconds / 100))}s`
  }

  loadMetric = metricKey => {
    const context = this.getContext()
    const [start, end] = this.state.range

    this.setState(prevState => ({
      chartState: {
        ...prevState.chartState,
        [metricKey]: {
          ...(prevState.chartState[metricKey] || {}),
          loading: true,
          error: '',
        },
      },
    }))

    return fetchVMMonitorRange(this.props.baseInfo, {
      team_name: context.teamName,
      region_name: context.regionName,
      service_alias: context.serviceAlias,
      metric_key: metricKey,
      start: start.unix(),
      end: end.unix(),
      step: this.getStep(),
    })
      .then(response => {
        this.setState(prevState => ({
          chartState: {
            ...prevState.chartState,
            [metricKey]: {
              loading: false,
              error: '',
              title: response?.title || '',
              unit: response?.unit || '',
              series: response?.series || [],
            },
          },
        }))
      })
      .catch(error => {
        this.setState(prevState => ({
          chartState: {
            ...prevState.chartState,
            [metricKey]: {
              ...(prevState.chartState[metricKey] || {}),
              loading: false,
              error: this.getErrorText(error),
              series: [],
            },
          },
        }))
      })
  }

  loadMetrics = () => {
    const definitions = [DISK_USAGE_PERCENT_METRIC, DISK_USED_BYTES_METRIC, ...MONITOR_METRICS]
    definitions.forEach(item => {
      this.loadMetric(item.key)
    })
  }

  handleRangeChange = values => {
    if (!values || values.length !== 2) {
      return
    }
    this.setState({ range: values })
  }

  handleQuery = () => {
    this.loadMetrics()
  }

  handleCardRefresh = metricKey => {
    this.loadMetric(metricKey)
  }

  handleDiskRefresh = () => {
    this.loadMetric(DISK_USAGE_PERCENT_METRIC.key)
    this.loadMetric(DISK_USED_BYTES_METRIC.key)
  }

  renderUnsupported = () => {
    return (
      <Alert
        type="warning"
        showIcon
        message={intl.get('monitor.unsupported.title')}
        description={intl.get('monitor.unsupported.desc')}
      />
    )
  }

  renderMissingContext = () => {
    return (
      <Alert
        type="error"
        showIcon
        message={intl.get('monitor.contextMissing.title')}
        description={intl.get('monitor.contextMissing.desc')}
      />
    )
  }

  renderToolbar = () => {
    const { range } = this.state
    return (
      <div className={styles.toolbar}>
        <RangePicker
          value={range}
          showTime
          format="YYYY-MM-DD HH:mm:ss"
          onChange={this.handleRangeChange}
        />
        <Button type="primary" onClick={this.handleQuery}>
          {intl.get('monitor.action.query')}
        </Button>
      </div>
    )
  }

  renderCards = () => {
    const { chartState } = this.state

    return (
      <div className={styles.grid}>
        {MONITOR_METRICS.map(item => (
          <MonitorCard
            key={item.key}
            metricKey={item.key}
            title={intl.get(item.titleKey)}
            state={chartState[item.key]}
            onRefresh={this.handleCardRefresh}
          />
        ))}
      </div>
    )
  }

  renderHeader = () => {
    const context = this.getContext()
    return (
      <div className={styles.header}>
        <div>
          <div className={styles.headerTitle}>{intl.get('monitor.page.title')}</div>
          <div className={styles.headerDesc}>{intl.get('monitor.page.desc')}</div>
        </div>
        <Text type="secondary">{context.serviceAlias}</Text>
      </div>
    )
  }

  render() {
    const context = this.getContext()
    if (context.method && context.method !== 'vm') {
      return <div className={styles.container}>{this.renderUnsupported()}</div>
    }
    if (!context.serviceAlias) {
      return <div className={styles.container}>{this.renderMissingContext()}</div>
    }

    return (
      <Fragment>
        <div className={styles.container}>
          {this.renderHeader()}
          {this.renderToolbar()}
          <DiskUsageCard
            percentState={this.state.chartState[DISK_USAGE_PERCENT_METRIC.key]}
            usedState={this.state.chartState[DISK_USED_BYTES_METRIC.key]}
            onRefresh={this.handleDiskRefresh}
          />
          {this.renderCards()}
        </div>
      </Fragment>
    )
  }
}
