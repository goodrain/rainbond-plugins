import React from 'react'
import { Button, Select, Space, Tooltip } from 'antd'
import { DeleteOutlined } from '@ant-design/icons'
import styles from '../index.less'

function renderOptionLabel(option) {
  const optionLabel = option?.data?.label || option?.label || ''

  return (
    <Tooltip title={optionLabel} placement="right">
      <span className={styles.conditionOptionText}>{optionLabel}</span>
    </Tooltip>
  )
}

function renderPlainOptionLabel(option) {
  const optionLabel = option?.data?.label || option?.label || ''

  return (
    <span className={styles.conditionOptionText}>{optionLabel}</span>
  )
}

export default function QueryConditionCard({
  condition,
  canDelete,
  labelOptions,
  operatorOptions,
  valueOptions,
  valuePlaceholder,
  valueDisabled,
  valueLoading,
  onChange,
  onRemove,
}) {
  return (
    <div className={styles.conditionCard}>
      <Space.Compact block className={styles.conditionFields}>
        <Select
          value={condition.label}
          options={labelOptions}
          placeholder="类型"
          className={`${styles.conditionSelect} ${styles.conditionLabelSelect}`}
          popupMatchSelectWidth={false}
          onChange={onChange(condition.id, 'label')}
          allowClear
          optionRender={renderOptionLabel}
          labelRender={renderOptionLabel}
        />
        <Select
          value={condition.operator}
          options={operatorOptions}
          placeholder="="
          className={`${styles.conditionSelect} ${styles.conditionOperatorSelect}`}
          optionLabelProp="value"
          popupMatchSelectWidth={false}
          onChange={onChange(condition.id, 'operator')}
          allowClear
        />
        <Select
          value={condition.value}
          options={valueOptions}
          placeholder={valuePlaceholder}
          className={`${styles.conditionSelect} ${styles.conditionValueSelect}`}
          popupMatchSelectWidth={false}
          onChange={onChange(condition.id, 'value')}
          allowClear
          disabled={valueDisabled}
          loading={valueLoading}
          showSearch
          optionFilterProp="label"
          optionRender={renderPlainOptionLabel}
          labelRender={renderPlainOptionLabel}
        />
        <Button
          className={`${styles.deleteButton} ${styles.compactDeleteButton}`}
          icon={<DeleteOutlined />}
          onClick={() => onRemove(condition.id)}
          disabled={!canDelete}
        />
      </Space.Compact>
    </div>
  )
}
