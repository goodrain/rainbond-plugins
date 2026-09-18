import React from 'react'
import { PlusOutlined } from '@ant-design/icons'
import styles from '../index.less'

export default function AddConditionCard({ disabled, onAdd }) {
  return (
    <div className={styles.addConditionSlot}>
      <button
        type="button"
        className={`${styles.addConditionCard} ${disabled ? styles.addConditionCardDisabled : ''}`}
        onClick={onAdd}
        disabled={disabled}
        aria-label="添加条件"
      >
        <PlusOutlined className={styles.addConditionIcon} />
      </button>
    </div>
  )
}
