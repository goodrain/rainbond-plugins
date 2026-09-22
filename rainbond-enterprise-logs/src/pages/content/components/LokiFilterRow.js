import React from 'react'
import { Button, DatePicker, Input, Select, Space, Tooltip } from 'antd'
import styles from '../index.less'

const { RangePicker } = DatePicker

function renderLokiOption(option) {
  const optionLabel = option?.data?.label || option?.label || ''

  return (
    <Tooltip title={optionLabel} placement="right">
      <span className={styles.lokiOptionLabel}>{optionLabel}</span>
    </Tooltip>
  )
}

export default function LokiFilterRow({
  lokiFilterOptions,
  ipFilterOperatorOptions,
  lokiInputPlaceholders,
  lineCountOptions,
  timeRangePresetOptions,
  autoRefreshOptions,
  lokiFilterType,
  lokiFilterValue,
  ipFilterOperator,
  lineCountPreset,
  timeRangePreset,
  timeRange,
  autoRefreshValue,
  logqlExpression,
  onLokiFilterTypeChange,
  onLokiFilterValueChange,
  onIpFilterOperatorChange,
  onLineCountPresetChange,
  onTimeRangePresetChange,
  onTimeRangeChange,
  onAutoRefreshChange,
  onEditLogql,
}) {
  const lokiInputPlaceholder =
    lokiInputPlaceholders[lokiFilterType] || '请输入过滤内容'
  const selectedLokiOption = lokiFilterOptions.find(item => item.value === lokiFilterType)
  const selectedLokiLabel = selectedLokiOption ? selectedLokiOption.label : null
  const isIpFilterExpression = lokiFilterType === 'ip_line_filter_expression'
  const isCustomTimeRange = timeRangePreset === 'custom'
  const hasLogqlExpression = Boolean(logqlExpression)

  return (
    <div className={styles.lokiFilterWrap}>
      <div className={styles.lokiRow}>
        <div className={styles.moreOptionsInline}>
          <Space.Compact className={styles.moreOptionFilterCompact}>
            <Tooltip title={selectedLokiLabel} placement="topLeft">
              <Select
                value={lokiFilterType}
                options={lokiFilterOptions}
                placeholder="过滤方式"
                className={styles.moreOptionFilterSelect}
                popupMatchSelectWidth={false}
                optionRender={renderLokiOption}
                onChange={onLokiFilterTypeChange}
                allowClear
              />
            </Tooltip>
            {isIpFilterExpression && (
              <Select
                value={ipFilterOperator}
                options={ipFilterOperatorOptions}
                className={styles.moreOptionOperatorSelect}
                onChange={onIpFilterOperatorChange}
              />
            )}
            <Input
              value={lokiFilterValue}
              placeholder={lokiInputPlaceholder}
              className={styles.moreOptionFilterInput}
              onChange={onLokiFilterValueChange}
              allowClear
            />
          </Space.Compact>
          <Select
            value={lineCountPreset}
            options={lineCountOptions}
            placeholder="日志行数"
            className={styles.moreOptionCompactSelect}
            onChange={onLineCountPresetChange}
          />
          <Select
            value={timeRangePreset}
            options={timeRangePresetOptions}
            className={styles.timeRangePresetSelect}
            onChange={onTimeRangePresetChange}
          />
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
          <Select
            value={autoRefreshValue}
            options={autoRefreshOptions}
            className={styles.autoRefreshSelect}
            onChange={onAutoRefreshChange}
          />
        </div>
      </div>
      <div className={styles.visualLogqlPreview}>
        <div className={styles.visualLogqlPreviewHeader}>
          <span>当前 LogQL</span>
          <Button
            type="link"
            size="small"
            disabled={!hasLogqlExpression}
            onClick={onEditLogql}
          >
            在 LogQL 中编辑
          </Button>
        </div>
        <code
          className={
            hasLogqlExpression
              ? styles.visualLogqlCode
              : styles.visualLogqlPlaceholder
          }
        >
          {logqlExpression || '选择团队后将实时生成 LogQL 查询语句'}
        </code>
      </div>
    </div>
  )
}
