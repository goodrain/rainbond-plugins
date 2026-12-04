import React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Space, Tabs } from 'antd';
import { useLocation, useHistory } from 'react-router-dom';
import queryString from 'query-string';
import PageLayout from '@/components/pageLayout';
import Webhooks from './Webhooks';
import Script from './Script';
import Channels from './Channels';
import Contacts from './Contacts';
import SMTP from './SMTP';
// @ts-ignore
import NotificationSettings from 'plus:/parcels/NotificationSettings';
import './style.less';
import './locale';

export default function index() {
  const { t } = useTranslation('notificationSettings');
  const { t: workflow } = useTranslation('alarmWorkflow');
  const { search, pathname } = useLocation();
  const query = queryString.parse(search);
  const history = useHistory();
  const [activeKey, setActiveKey] = React.useState((query.tab as string) || 'overview');
  React.useEffect(() => {
    setActiveKey((query.tab as string) || 'overview');
  }, [search]);
  const panes = [
    {
      key: 'overview',
      tab: workflow('notifications'),
      content: (
        <>
          <Alert className='alarm-workflow-help' type='info' showIcon message={workflow('notificationIntro')} />
          <Space wrap>
            <Button type='primary' onClick={() => history.push('/user-groups')}>
              {workflow('groups')}
            </Button>
            <Button onClick={() => history.push('/users')}>{workflow('members')}</Button>
            <Button onClick={() => history.push('/account/profile/info')}>{workflow('myContacts')}</Button>
          </Space>
        </>
      ),
    },
    {
      key: 'webhooks',
      tab: t('webhooks.title'),
      content: (
        <>
          <Alert className='alarm-workflow-help' type='warning' showIcon message={workflow('integrationHelp')} />
          <Webhooks />
        </>
      ),
    },
    {
      key: 'script',
      tab: t('script.title'),
      content: <Script />,
    },
    {
      key: 'channels',
      tab: t('channels.title'),
      content: <Channels />,
    },
    {
      key: 'contacts',
      tab: t('contacts.title'),
      content: (
        <>
          <Alert className='alarm-workflow-help' type='info' message={workflow('fieldHelp')} />
          <Contacts />
        </>
      ),
    },
    {
      key: 'smtp',
      tab: t('smtp.title'),
      content: <SMTP />,
    },
    ...(NotificationSettings() || []),
  ];

  return (
    <PageLayout title={t('title')}>
      <div>
        <div
          className='n9e-border-base'
          style={{
            padding: '0 10px 10px 10px',
          }}
        >
          <Tabs
            activeKey={activeKey}
            onChange={(val) => {
              setActiveKey(val);
              history.push({
                pathname,
                search: `?tab=${val}`,
              });
            }}
          >
            {panes.map((pane) => {
              return (
                <Tabs.TabPane tab={pane.tab} key={pane.key}>
                  {pane.content}
                </Tabs.TabPane>
              );
            })}
          </Tabs>
        </div>
      </div>
    </PageLayout>
  );
}
