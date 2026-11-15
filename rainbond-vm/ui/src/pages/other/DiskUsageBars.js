import React from 'react'
import { Empty } from 'antd'
import { HddOutlined } from '@ant-design/icons'
import theme from 'antd/es/theme'
import intl from 'react-intl-universal'
import { buildDiskUsageRows } from './diskUsageHelpers'
import styles from './index.less'

const formatCapacity = value => {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return intl.get('monitor.disk.unknown')
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log2(Math.max(1, value)) / 10)))
  return `${(value / (1024 ** index)).toFixed(2)} ${units[index]}`
}

export default function DiskUsageBars({ percentSeries = [], usedSeries = [] }) {
  const { token } = theme.useToken()
  const disks = buildDiskUsageRows({ percentSeries, usedSeries, fallbackName: intl.get('monitor.series.default') })
  if (!disks.length) {
    return (
      <div className={styles.diskEmpty}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={intl.get('monitor.empty.card')} />
      </div>
    )
  }

  return (
    <div className={styles.diskBars} role="list" style={{
      '--disk-primary': token.colorPrimary,
      '--disk-primary-bg': token.colorPrimaryBg,
      '--disk-text': token.colorText,
      '--disk-text-secondary': token.colorTextSecondary,
      '--disk-border': token.colorBorderSecondary,
      '--disk-track': token.colorFillSecondary,
      '--disk-font-size': `${token.fontSize}px`,
      '--disk-small-font-size': `${token.fontSizeSM}px`,
      '--disk-value-font-size': `${token.fontSizeLG}px`,
      '--disk-radius': `${token.borderRadius}px`,
    }}>
      {disks.map(disk => {
        const hasPercent = disk.displayPercent !== null && disk.displayPercent !== undefined
        const percentText = hasPercent ? `${disk.displayPercent.toFixed(2)}%` : intl.get('monitor.disk.unknown')
        const free = Number.isFinite(disk.total) && Number.isFinite(disk.used)
          ? Math.max(0, disk.total - disk.used) : null
        return (
          <div className={styles.diskBarRow} key={disk.name} role="listitem">
            <div className={styles.diskBarTitle}>
              <span className={styles.diskBarIcon} aria-hidden="true"><HddOutlined /></span>
              <span className={styles.diskBarName} title={disk.name}>{disk.name}</span>
            </div>
            <div className={styles.diskBarUsage}>
              <div className={styles.diskBarHeader}>
                <span className={styles.diskBarCapacity}>
                  <span className={styles.diskBarUsed}>{formatCapacity(disk.used)}</span>
                  <span className={styles.diskBarTotal}> / {formatCapacity(disk.total)}</span>
                </span>
                <span className={styles.diskBarPercent}>
                  {hasPercent && <span className={styles.diskBarLabel}>{intl.get('monitor.disk.usedLabel')} </span>}
                  {percentText}
                </span>
              </div>
              <div className={styles.diskBarTrack} role="progressbar" aria-label={disk.name}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={hasPercent ? disk.displayPercent : undefined}
                aria-valuetext={hasPercent ? percentText : intl.get('monitor.disk.noUsage')}>
                <div className={styles.diskBarFill} style={{ width: `${hasPercent ? disk.displayPercent : 0}%` }} />
              </div>
            </div>
            <div className={styles.diskBarFree}>
              <span className={styles.diskBarFreeValue}>{formatCapacity(free)}</span>
              <span className={styles.diskBarLabel}>{intl.get('monitor.disk.freeLabel')}</span>
            </div>
          </div>
        )
      })}
    </div>
  )
}
