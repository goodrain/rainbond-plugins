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
import React, { ReactNode } from 'react';
import { useHistory } from 'react-router-dom';
import { RollbackOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { Button, Space } from 'antd';
import Navigation from '@/components/AlarmWorkflow/Navigation';
import './index.less';
import './locale';

interface IPageLayoutProps {
  icon?: ReactNode;
  title?: String | JSX.Element;
  children?: ReactNode;
  introIcon?: ReactNode;
  rightArea?: ReactNode;
  customArea?: ReactNode;
  showBack?: Boolean;
  backPath?: string;
  docFn?: Function;
  embedded?: boolean;
}

const PageLayout: React.FC<IPageLayoutProps> = ({ icon, title, rightArea, children, customArea, showBack, backPath, embedded }) => {
  const { t } = useTranslation('pageLayout');
  const history = useHistory();
  if (embedded) return <div className='alarm-embedded-page'>{children}</div>;
  return (
    <div className='page-wrapper'>
      <Navigation />
      {(title || showBack || rightArea) && (
        <header className='alarm-page-heading'>
          <Space>
            {showBack && (
              <Button icon={<RollbackOutlined />} onClick={() => (backPath ? history.push(backPath) : history.goBack())}>
                {t('common:btn.back', { defaultValue: '返回' })}
              </Button>
            )}
            {icon}
            <h2>{title}</h2>
          </Space>
          {rightArea}
        </header>
      )}
      {customArea}
      <div className='alarm-page-body'>{children}</div>
    </div>
  );
};

export default PageLayout;
