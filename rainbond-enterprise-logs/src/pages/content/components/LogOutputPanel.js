import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button, Input, Spin, Tooltip } from 'antd'
import {
  DownloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import styles from '../index.less'

const LOG_ROW_ESTIMATED_HEIGHT = 32
const LOG_OVERSCAN = 8
const LOG_VIEWPORT_HEIGHT = 520

function escapeHighlightKeyword(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function getPanelViewportHeight() {
  if (typeof window === 'undefined') {
    return LOG_VIEWPORT_HEIGHT
  }

  return Math.floor(window.innerHeight * 0.85)
}

function getRowKey(item, index) {
  return item.id || `${item.time}-${item.message}-${index}`
}

function findStartIndex(offsets, heights, scrollTop) {
  if (!offsets.length) {
    return 0
  }

  let low = 0
  let high = offsets.length - 1
  let answer = offsets.length - 1

  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const rowBottom = offsets[middle] + heights[middle]

    if (rowBottom >= scrollTop) {
      answer = middle
      high = middle - 1
    } else {
      low = middle + 1
    }
  }

  return answer
}

function findEndIndex(offsets, viewportBottom) {
  if (!offsets.length) {
    return 0
  }

  let low = 0
  let high = offsets.length - 1
  let answer = 0

  while (low <= high) {
    const middle = Math.floor((low + high) / 2)

    if (offsets[middle] <= viewportBottom) {
      answer = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }

  return answer
}

function renderHighlightedText(text, keyword, highlightClassName) {
  const content = String(text || '')
  const normalizedKeyword = String(keyword || '').trim()

  if (!content || !normalizedKeyword) {
    return content
  }

  const matcher = new RegExp(`(${escapeHighlightKeyword(normalizedKeyword)})`, 'ig')
  const parts = content.split(matcher)

  if (parts.length <= 1) {
    return content
  }

  return parts.map((part, index) =>
    part.toLowerCase() === normalizedKeyword.toLowerCase() ? (
      <span key={`${part}-${index}`} className={highlightClassName}>
        {part}
      </span>
    ) : (
      part
    )
  )
}

export default function LogOutputPanel({
  logKeyword,
  onLogKeywordChange,
  onDownloadLogs,
  logLines,
  previewCount,
  logLoading,
  logTotal,
  logCountFailed,
  downloadLoading,
  downloadLoaded,
  downloadDisabled,
}) {
  const panelRef = useRef(null)
  const searchInputRef = useRef(null)
  const rowRefs = useRef(new Map())
  const [scrollTop, setScrollTop] = useState(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [rowHeights, setRowHeights] = useState({})
  const [viewportHeight, setViewportHeight] = useState(LOG_VIEWPORT_HEIGHT)

  const virtualRows = useMemo(() => {
    const keys = []
    const heights = []
    const offsets = []
    let totalHeight = 0

    logLines.forEach((item, index) => {
      const key = getRowKey(item, index)
      const height = rowHeights[key] || LOG_ROW_ESTIMATED_HEIGHT

      keys.push(key)
      heights.push(height)
      offsets.push(totalHeight)
      totalHeight += height
    })

    const startIndex = Math.max(
      0,
      findStartIndex(offsets, heights, scrollTop) - LOG_OVERSCAN
    )
    const endIndex = Math.min(
      logLines.length,
      findEndIndex(offsets, scrollTop + viewportHeight) + 1 + LOG_OVERSCAN
    )

    return {
      keys,
      heights,
      offsets,
      totalHeight,
      startIndex,
      endIndex,
      visibleRows: logLines.slice(startIndex, endIndex).map((item, index) => {
        const rowIndex = startIndex + index
        return {
          item,
          rowIndex,
          key: keys[rowIndex],
          top: offsets[rowIndex],
        }
      }),
    }
  }, [logLines, rowHeights, scrollTop, viewportHeight])

  useEffect(() => {
    if (searchOpen && searchInputRef.current) {
      searchInputRef.current.focus()
    }
  }, [searchOpen])

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined
    }

    const handleResize = () => {
      if (panelRef.current) {
        setViewportHeight(getPanelViewportHeight(panelRef.current))
      }
    }

    handleResize()
    window.addEventListener('resize', handleResize)
    return () => {
      window.removeEventListener('resize', handleResize)
    }
  }, [])

  useLayoutEffect(() => {
    if (!virtualRows.visibleRows.length) {
      return
    }

    const nextHeights = {}
    let changed = false

    virtualRows.visibleRows.forEach(row => {
      const currentNode = rowRefs.current.get(row.key)
      if (!currentNode) {
        return
      }

      const nextHeight = Math.ceil(currentNode.getBoundingClientRect().height)
      if (nextHeight && rowHeights[row.key] !== nextHeight) {
        nextHeights[row.key] = nextHeight
        changed = true
      }
    })

    if (changed) {
      setRowHeights(prevState => ({
        ...prevState,
        ...nextHeights,
      }))
    }
  }, [rowHeights, virtualRows.visibleRows])

  return (
    <section className={`${styles.section} ${styles.outputSection}`}>
      <div className={styles.sectionHeader} style={{ marginBottom: 12 }}>
        <div className={styles.sectionHeaderLeft}>
          <h3 className={styles.sectionHeading}>日志</h3>
          {Number.isFinite(logTotal) && (
            <span className={styles.logResultSummary}>
              当前范围共 {logTotal.toLocaleString()} 条，页面已加载 {previewCount.toLocaleString()} 条
            </span>
          )}
          {logCountFailed && (
            <span className={styles.logCountWarning}>
              日志总量统计失败，完整下载仍会按时间范围分段获取
            </span>
          )}
          {downloadLoading && (
            <span className={styles.logDownloadProgress}>
              正在获取 {downloadLoaded.toLocaleString()}
              {Number.isFinite(logTotal) ? ` / ${logTotal.toLocaleString()}` : ''} 条
            </span>
          )}
        </div>
        <div className={styles.outputActions}>
          {searchOpen && (
            <Input
              ref={searchInputRef}
              value={logKeyword}
              placeholder="请输入关键字"
              className={styles.logKeywordInput}
              onChange={onLogKeywordChange}
              allowClear
            />
          )}
          <Tooltip title="搜索关键字">
            <Button
              className={styles.iconActionButton}
              icon={<SearchOutlined />}
              onClick={() => setSearchOpen(prevState => !prevState)}
            />
          </Tooltip>
          <Tooltip title="下载当前查询范围的完整日志">
            <Button
              className={styles.iconActionButton}
              icon={<DownloadOutlined />}
              onClick={onDownloadLogs}
              loading={downloadLoading}
              disabled={downloadDisabled}
            />
          </Tooltip>
        </div>
      </div>
      <div
        className={styles.consolePanel}
        style={{ height: viewportHeight }}
        ref={panelRef}
        onScroll={event => setScrollTop(event.currentTarget.scrollTop)}
      >
        {logLoading && logLines.length === 0 && (
          <div className={styles.consoleStateWrap}>
            <div className={styles.consoleLoadingState}>
              <Spin size="large" />
              <div className={styles.consoleLoadingText}>日志加载中，请稍候...</div>
            </div>
          </div>
        )}
        {logLines.length > 0 && (
          <div
            className={styles.consoleCanvas}
            style={{ height: virtualRows.totalHeight }}
          >
            {virtualRows.visibleRows.map(row => {
              return (
                <div
                  key={row.key}
                  ref={node => {
                    if (node) {
                      rowRefs.current.set(row.key, node)
                    } else {
                      rowRefs.current.delete(row.key)
                    }
                  }}
                  className={styles.logLine}
                  style={{ top: row.top }}
                  title={row.item.tooltipText || row.item.message}
                >
                  <span className={styles.logTime}>
                    {renderHighlightedText(row.item.time, logKeyword, styles.logHighlight)}
                  </span>
                  <span className={`${styles.logLevel} ${styles[`level${row.item.level}`]}`}>
                    {renderHighlightedText(`[${row.item.level}]`, logKeyword, styles.logHighlight)}
                  </span>
                  <span className={styles.logMessage}>
                    {renderHighlightedText(row.item.message, logKeyword, styles.logHighlight)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
        {logLoading && logLines.length > 0 && (
          <div className={styles.consoleRefreshingBadge}>刷新中...</div>
        )}
        {!logLoading && logLines.length === 0 && (
          <div className={styles.consoleStateWrap}>
            <div className={styles.consoleEmpty}>暂无日志</div>
          </div>
        )}
      </div>
    </section>
  )
}
