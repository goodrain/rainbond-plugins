/*
 * Copyright 2022 Nightingale Team
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 */
import React, { useContext, useEffect, useState } from 'react';
import { Select } from 'antd';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import PageLayout from '@/components/pageLayout';
import BlankBusinessPlaceholder from '@/components/BlankBusinessPlaceholder';
import { CommonStateContext } from '@/App';
import List from './List';
import Add from './Add';
import Edit from './Edit';
import './locale';
import './style.less';

export { Add, Edit };
const N9E_ALERT_NODE_ID = 'N9E_ALERT_NODE_ID';

export default function AlertRules() {
  const { businessGroup, businessGroupOnChange, busiGroups } = useContext(CommonStateContext);
  const { t } = useTranslation('alarmWorkflow');
  const { search } = useLocation();
  useEffect(() => {
    const id = new URLSearchParams(search).get('ids');
    if (id && busiGroups.some((group) => String(group.id) === id)) {
      businessGroupOnChange(id);
      setAll(false);
      localStorage.removeItem(N9E_ALERT_NODE_ID);
    }
  }, [search]);
  const [all, setAll] = useState(localStorage.getItem(N9E_ALERT_NODE_ID) === '-2' || !businessGroup.isLeaf);
  const selected = all ? '-2' : String(businessGroup.id || busiGroups[0]?.id || '');
  return (
    <PageLayout title={t('rules')}>
      <div className='alert-rules-container'>
        <div className='alarm-rule-scope'>
          <label htmlFor='alarm-business-group'>{t('chooseBusiness')}</label>
          <Select
            id='alarm-business-group'
            showSearch
            optionFilterProp='label'
            style={{ minWidth: 220 }}
            value={selected}
            options={[{ value: '-2', label: t('allBusiness') }, ...busiGroups.map((group) => ({ value: String(group.id), label: group.name }))]}
            onChange={(value) => {
              setAll(value === '-2');
              if (value === '-2') localStorage.setItem(N9E_ALERT_NODE_ID, '-2');
              else {
                localStorage.removeItem(N9E_ALERT_NODE_ID);
                businessGroupOnChange(value);
              }
            }}
          />
        </div>
        {busiGroups.length ? <List gids={all ? undefined : selected} /> : <BlankBusinessPlaceholder text={t('rules')} />}
      </div>
    </PageLayout>
  );
}
