import React from 'react'
import { Button, DatePicker, Input, Select } from 'antd'
import styles from '../index.less'

const { RangePicker } = DatePicker
const { TextArea } = Input

function getTeamItem(conditionItems) {
  return conditionItems.find(item => item.condition.label === 'namespace')
}

export default function LogQLQueryPanel({
  conditionItems,
  logqlQuery,
  logqlError,
  maxQueryLength,
  lineCountOptions,
  timeRangePresetOptions,
  autoRefreshOptions,
  lineCountPreset,
  timeRangePreset,
  timeRange,
  autoRefreshValue,
  queryLoading,
  queryDisabled,
  onTeamChange,
  onQueryChange,
  onUseExample,
  onClearQuery,
  onLineCountPresetChange,
  onTimeRangePresetChange,
  onTimeRangeChange,
  onAutoRefreshChange,
  onStartQuery,
}) {
  const teamItem = getTeamItem(conditionItems)
  const selectedNamespace = teamItem?.condition?.value
  const isCustomTimeRange = timeRangePreset === 'custom'

  const handleEditorKeyDown = event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault()
      onStartQuery()
    }
  }

  return (
    <div className={styles.logqlPanel}>
      <div className={styles.logqlQueryGrid}>
        <div className={styles.logqlScopeColumn}>
          <label className={styles.simpleConditionField}>
            <span className={styles.simpleConditionLabel}>
              团队范围
              <span className={styles.requiredMark}> *</span>
            </span>
            <Select
              value={selectedNamespace}
              options={teamItem?.options || []}
              placeholder={teamItem?.placeholder || '请选择团队'}
              className={styles.simpleConditionSelect}
              popupMatchSelectWidth={false}
              onChange={onTeamChange}
              allowClear
              disabled={teamItem?.disabled}
              loading={teamItem?.loading}
              showSearch
              optionFilterProp="label"
            />
          </label>
          <div className={styles.logqlScopeHint}>
            请选择查询团队，语句中的
            {' '}
            <code>namespace</code>
            {' '}
            必须与所选团队一致。
          </div>
        </div>

        <div className={styles.logqlEditorColumn}>
          <div className={styles.logqlEditorHeader}>
            <span>
              LogQL 查询语句
              <span className={styles.requiredMark}> *</span>
            </span>
            <span className={styles.logqlEditorActions}>
              <Button type="link" size="small" onClick={onUseExample}>
                使用示例
              </Button>
              <Button type="link" size="small" onClick={onClearQuery}>
                清空
              </Button>
            </span>
          </div>
          <div className={styles.logqlEditorShell}>
            <TextArea
              aria-label="LogQL 查询语句"
              value={logqlQuery}
              maxLength={maxQueryLength}
              autoSize={{ minRows: 4, maxRows: 10 }}
              placeholder={'例如：{namespace="team", service_alias="component"} |= "error"'}
              className={styles.logqlEditor}
              onChange={onQueryChange}
              onKeyDown={handleEditorKeyDown}
              spellCheck={false}
            />
            <div className={styles.logqlEditorFooter}>
              <span>Ctrl / ⌘ + Enter 运行查询 · 仅支持日志型 LogQL</span>
              <span className={styles.logqlLanguageTag}>LogQL</span>
            </div>
          </div>
          <div
            className={styles.logqlValidationError}
            role={logqlError ? 'alert' : undefined}
          >
            {logqlError}
          </div>
        </div>
      </div>

      <div className={styles.logqlControlRow}>
        <div className={styles.logqlControlGroup}>
          <label className={styles.logqlControlField}>
            <span>展示行数</span>
            <Select
              value={lineCountPreset}
              options={lineCountOptions}
              className={styles.logqlControlSelect}
              onChange={onLineCountPresetChange}
            />
          </label>
          <label className={styles.logqlControlField}>
            <span>时间范围</span>
            <Select
              value={timeRangePreset}
              options={timeRangePresetOptions}
              className={styles.logqlControlSelectWide}
              onChange={onTimeRangePresetChange}
            />
          </label>
          {isCustomTimeRange && (
            <RangePicker
              value={timeRange}
              className={styles.timeRangePickerInline}
              showTime
              format="YYYY-MM-DD HH:mm:ss"
              placeholder={['开始时间', '结束时间']}
              onChange={onTimeRangeChange}
            />
          )}
          <label className={styles.logqlControlField}>
            <span>自动刷新</span>
            <Select
              value={autoRefreshValue}
              options={autoRefreshOptions}
              className={styles.logqlControlSelectWide}
              onChange={onAutoRefreshChange}
            />
          </label>
        </div>
        <Button
          type="primary"
          className={styles.simpleRunButton}
          onClick={() => onStartQuery()}
          loading={queryLoading}
          disabled={queryDisabled}
        >
          运行查询
        </Button>
      </div>
    </div>
  )
}
