import React from 'react'
import { Button, Select, Tooltip } from 'antd'
import styles from '../index.less'

function renderOptionLabel(option) {
  const optionLabel = option?.data?.label || option?.label || ''

  return (
    <Tooltip title={optionLabel} placement="right">
      <span className={styles.conditionOptionText}>{optionLabel}</span>
    </Tooltip>
  )
}

function getItem(conditionItems, label) {
  return conditionItems.find(item => item.condition.label === label)
}

export default function QueryScopePath({
  conditionItems,
  onChange,
  onStartQuery,
  queryLoading,
  queryDisabled,
}) {
  const renderCondition = (label, title, required) => {
    const item = getItem(conditionItems, label)

    return (
      <label className={styles.simpleConditionField}>
        <span className={styles.simpleConditionLabel}>
          {title}
          <span className={styles.simpleConditionRequirement}>
            {required ? ' *' : ' 可选'}
          </span>
        </span>
        <Select
          value={item.condition.value}
          options={item.options}
          placeholder={item.placeholder}
          className={styles.simpleConditionSelect}
          popupMatchSelectWidth={false}
          onChange={onChange(item.condition.label)}
          allowClear
          disabled={item.disabled}
          loading={item.loading}
          showSearch
          optionFilterProp="label"
          optionRender={renderOptionLabel}
        />
      </label>
    )
  }

  return (
    <div className={styles.simpleConditionRow}>
      {renderCondition('namespace', '团队', true)}
      {renderCondition('service_alias', '组件', true)}
      {renderCondition('container', '容器', false)}
      {renderCondition('stream', '日志级别', false)}
      <Button
        type="primary"
        className={styles.simpleRunButton}
        onClick={onStartQuery}
        loading={queryLoading}
        disabled={queryDisabled}
      >
        运行查询
      </Button>
    </div>
  )
}
