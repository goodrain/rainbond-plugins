import React from 'react';
import { Empty } from 'antd';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';

export default function EmptyEvents() {
  const { t } = useTranslation('alarmWorkflow');
  return (
    <Empty description={t('noEvents')}>
      <Link to='/alert-rules'>{t('viewRules')}</Link>
    </Empty>
  );
}
