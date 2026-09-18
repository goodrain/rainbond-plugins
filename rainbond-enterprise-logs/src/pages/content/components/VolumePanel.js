import React, { useEffect, useMemo, useRef } from 'react'
import dayjs from 'dayjs'
import { Button, Empty, Skeleton } from 'antd'
import { DownOutlined, RightOutlined } from '@ant-design/icons'
import * as echarts from 'echarts'
import styles from '../index.less'

const LEVEL_ORDER = ['error', 'warn', 'info', 'debug', 'trace']

function getCssVar(name, fallback) {
  if (typeof window === 'undefined') {
    return fallback
  }

  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function getLevelColors() {
  return {
    error: getCssVar('--rbd-error-status', '#CD0200'),
    warn: getCssVar('--rbd-warning-status', '#F69D4A'),
    info: getCssVar('--rbd-success-status', '#00D777'),
    debug: getCssVar('--rbd-processing-status', '#1890ff'),
    trace: getCssVar('--rbd-down-status', '#708090'),
    other: getCssVar('--rbd-down-status', '#708090'),
  }
}

function getLevelKey(frame) {
  const labels = frame?.schema?.fields?.[1]?.labels || {}
  const rawLevel = labels.level || labels.detected_level || 'other'
  return String(rawLevel).toLowerCase()
}

function sortLevels(levels) {
  return levels.sort((left, right) => {
    const leftIndex = LEVEL_ORDER.indexOf(left)
    const rightIndex = LEVEL_ORDER.indexOf(right)

    if (leftIndex === -1 && rightIndex === -1) {
      return left.localeCompare(right)
    }

    if (leftIndex === -1) {
      return 1
    }

    if (rightIndex === -1) {
      return -1
    }

    return leftIndex - rightIndex
  })
}

function normalizeFrames(frames) {
  const timestampMap = new Map()
  const levels = []

  frames.forEach(frame => {
    const level = getLevelKey(frame)
    if (!levels.includes(level)) {
      levels.push(level)
    }

    const [timestamps = [], values = []] = frame?.data?.values || []
    timestamps.forEach((timestamp, index) => {
      if (!timestampMap.has(timestamp)) {
        timestampMap.set(timestamp, {
          timestamp,
          values: {},
        })
      }

      timestampMap.get(timestamp).values[level] = Number(values[index] || 0)
    })
  })

  const orderedLevels = sortLevels(levels)
  const points = Array.from(timestampMap.values())
    .sort((left, right) => left.timestamp - right.timestamp)
    .map(item => ({
      timestamp: item.timestamp,
      label: dayjs(item.timestamp).format('HH:mm'),
      values: orderedLevels.reduce((acc, level) => {
        acc[level] = item.values[level] || 0
        return acc
      }, {}),
    }))

  return {
    levels: orderedLevels,
    points,
  }
}

export default function VolumePanel({
  frames = [],
  loading,
  collapsed,
  onToggleCollapse,
}) {
  const chartRef = useRef(null)
  const chartInstanceRef = useRef(null)
  const { levels, points } = useMemo(() => normalizeFrames(frames), [frames])
  const levelColors = useMemo(() => getLevelColors(), [])
  const levelTotals = useMemo(
    () =>
      levels.reduce((acc, level) => {
        acc[level] = points.reduce((sum, item) => sum + Number(item.values[level] || 0), 0)
        return acc
      }, {}),
    [levels, points]
  )
  const hasData = points.length > 0 && levels.length > 0

  useEffect(() => {
    if (collapsed || !chartRef.current || chartInstanceRef.current) {
      return undefined
    }

    const chart = echarts.init(chartRef.current)
    chartInstanceRef.current = chart
    const handleResize = () => chart.resize()
    window.addEventListener('resize', handleResize)

    return () => {
      window.removeEventListener('resize', handleResize)
      chart.dispose()
      chartInstanceRef.current = null
    }
  }, [collapsed, hasData])

  useEffect(() => {
    if (collapsed) {
      return
    }

    const chart = chartInstanceRef.current
    if (!chart) {
      return
    }

    if (!hasData) {
      chart.clear()
      chart.hideLoading()
      return
    }

    const themeTokens = {
      backgroundColor: getCssVar('--rbd-background-color', '#f2f4f7'),
      borderColor: getCssVar('--rbd-border-color-base', '#E2E2E2'),
      headingColor: getCssVar('--rbd-heading-color', '#495464'),
      textColor: getCssVar('--rbd-text-color', '#495464'),
      textColorSecondary: getCssVar('--rbd-text-color-secondary', '#676f83'),
      labelColorSecondary: getCssVar('--rbd-label-color-secondary', '#8d9bad'),
      contentSize: getCssVar('--rbd-content-size', '14px'),
      auxiliarySize: getCssVar('--rbd-auxiliary-size', '12px'),
    }
    const option = {
      color: levels.map(level => levelColors[level] || levelColors.other),
      animationDuration: 400,
      tooltip: {
        trigger: 'axis',
        axisPointer: {
          type: 'shadow',
        },
        backgroundColor: '#fff',
        borderColor: themeTokens.borderColor,
        borderWidth: 1,
        textStyle: {
          color: themeTokens.textColor,
          fontSize: Number.parseInt(themeTokens.contentSize, 10) || 14,
        },
        formatter: params => {
          if (!params || !params.length) {
            return ''
          }

          const point = points[params[0].dataIndex]
          const lines = [`${dayjs(point.timestamp).format('YYYY-MM-DD HH:mm')}`]
          let total = 0

          params.forEach(item => {
            const value = Number(item.value || 0)
            total += value
            if (value > 0) {
              lines.push(`${item.marker}${item.seriesName}: ${value}`)
            }
          })

          lines.push(`总量: ${total}`)
          return lines.join('<br/>')
        },
      },
      legend: {
        show: false,
      },
      grid: {
        top: 18,
        left: 48,
        right: 20,
        bottom: 28,
        containLabel: false,
      },
      xAxis: {
        type: 'category',
        data: points.map(item => item.label),
        axisTick: {
          alignWithLabel: true,
        },
        axisLine: {
          lineStyle: {
            color: themeTokens.borderColor,
          },
        },
        axisLabel: {
          color: themeTokens.textColorSecondary,
          fontSize: Number.parseInt(themeTokens.auxiliarySize, 10) || 12,
        },
      },
      yAxis: {
        type: 'value',
        minInterval: 1,
        splitLine: {
          lineStyle: {
            color: themeTokens.borderColor,
            type: 'dashed',
          },
        },
        axisLine: {
          show: false,
        },
        axisTick: {
          show: false,
        },
        axisLabel: {
          color: themeTokens.textColorSecondary,
          fontSize: Number.parseInt(themeTokens.auxiliarySize, 10) || 12,
        },
      },
      series: levels.map(level => ({
        name: level,
        type: 'bar',
        stack: 'total',
        barMaxWidth: 18,
        emphasis: {
          focus: 'series',
        },
        data: points.map(item => item.values[level] || 0),
      })),
    }

    chart.setOption(option, true)
    chart.hideLoading()
  }, [collapsed, hasData, levelColors, levels, points])

  const headerActions = (
    <div className={styles.volumeHeaderActions}>
      <Button
        type="text"
        size="small"
        className={styles.volumeToggleButton}
        icon={collapsed ? <RightOutlined /> : <DownOutlined />}
        onClick={onToggleCollapse}
      >
        {collapsed ? '展开' : '收起'}
      </Button>
    </div>
  )

  if (collapsed) {
    return (
      <section className={`${styles.section} ${styles.volumeSectionCollapsed}`}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionHeaderLeft}>
            <h3 className={styles.sectionHeading}>日志卷</h3>
          </div>
          {headerActions}
        </div>
      </section>
    )
  }

  if (loading && !hasData) {
    return (
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionHeaderLeft}>
            <h3 className={styles.sectionHeading}>日志卷</h3>
          </div>
          {headerActions}
        </div>
        <div className={styles.volumeLoadingSkeleton}>
          <Skeleton
            active
            title={false}
            paragraph={{
              rows: 7,
              width: ['98%', '94%', '100%', '96%', '92%', '97%', '88%'],
            }}
          />
        </div>
      </section>
    )
  }

  if (!hasData) {
    return (
      <section className={styles.section}>
        <div className={styles.sectionHeader}>
          <div className={styles.sectionHeaderLeft}>
            <h3 className={styles.sectionHeading}>日志卷</h3>
          </div>
          {headerActions}
        </div>
        <div className={styles.volumePlaceholder}>
          <Empty
            description="当前筛选条件下暂无日志卷数据"
            image={Empty.PRESENTED_IMAGE_SIMPLE}
          />
        </div>
      </section>
    )
  }

  return (
    <section className={styles.section}>
      <div className={styles.sectionHeader}>
        <div className={styles.sectionHeaderLeft}>
          <h3 className={styles.sectionHeading}>日志卷</h3>
        </div>
        {headerActions}
      </div>
      {!collapsed && (
        <div className={styles.volumeChartCard}>
          <div className={styles.volumeChartBox}>
            <div ref={chartRef} className={styles.volumeChartCanvas} />
          </div>
          <div className={styles.volumeChartMeta}>
            {levels.map(level => (
              <div key={level} className={styles.volumeLegendItem}>
                <span
                  className={styles.volumeLegendDot}
                  style={{ backgroundColor: levelColors[level] || levelColors.other }}
                />
                <span className={styles.volumeLegendText}>{level}</span>
                <span className={styles.volumeLegendValue}>
                  {Number(levelTotals[level] || 0).toLocaleString('zh-CN')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
