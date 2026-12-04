import React from 'react';
import { Alert, Button, Menu } from 'antd';
import { useHistory, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAlarmPermissions } from './Permissions';
import './locale';
import './style.less';

export default function Navigation() {
  const { t } = useTranslation('alarmWorkflow');
  const history = useHistory();
  const { pathname } = useLocation();
  const { can, error, retry } = useAlarmPermissions();
  const sections = [
    {
      key: 'events',
      label: t('events'),
      pages: [
        ['/alert-cur-events', t('active')],
        ['/alert-his-events', t('history')],
      ],
    },
    {
      key: 'rules',
      label: t('rules'),
      pages: [
        ['/alert-rules', t('rules')],
        ['/alert-rules-built-in', t('builtin')],
      ],
    },
    {
      key: 'notifications',
      label: t('notifications'),
      pages: [
        ['/user-groups', t('groups')],
        ['/users', t('members')],
        ['/account/profile/info', t('myContacts')],
        ['/help/notification-tpls', t('templates')],
      ],
    },
    { key: 'mutes', label: t('mutes'), pages: [['/alert-mutes', t('mutes')]] },
    {
      key: 'settings',
      label: t('settings'),
      pages: [
        ['/help/source', t('datasource')],
        ['/busi-groups', t('business')],
        ['/help/notification-settings', t('channels')],
        ['/permissions', t('permissions')],
        ['/help/servers', t('engine')],
        ['/help/version', t('version')],
        ['/help/variable-configs', t('variables')],
        ['/help/sso', t('sso')],
        ['/site-settings', t('site')],
        ['/help/migrate', t('migrate')],
      ],
    },
    {
      key: 'more',
      label: t('more'),
      pages: [
        ['/alert-subscribes', t('subscriptions')],
        ['/job-tpls', t('jobs')],
        ['/metric/explorer', 'PromQL'],
        ['/dashboards', t('dashboards')],
      ],
    },
  ];
  const visible = sections
    .map((section) => ({ ...section, pages: section.pages.filter(([path]) => path.startsWith('/account/') || can(path)) }))
    .filter((section) => section.pages.length);
  const selected = visible
    .flatMap((section) => section.pages)
    .map(([path]) => path)
    .sort((a, b) => b.length - a.length)
    .find((path) => pathname === path || pathname.startsWith(path + '/'));
  return (
    <nav className='alarm-navigation' aria-label={t('rules')}>
      {error && <Alert type='warning' showIcon message={t('permissionError')} action={<Button onClick={retry}>{t('retry')}</Button>} />}
      <Menu mode='horizontal' selectedKeys={selected ? [selected] : []} onClick={({ key }) => history.push(String(key))}>
        {visible.map((section) =>
          section.pages.length === 1 ? (
            <Menu.Item key={section.pages[0][0]}>{section.label}</Menu.Item>
          ) : (
            <Menu.SubMenu key={section.key} title={section.label}>
              {section.pages.map(([path, label]) => (
                <Menu.Item key={path}>{label}</Menu.Item>
              ))}
            </Menu.SubMenu>
          ),
        )}
      </Menu>
    </nav>
  );
}
