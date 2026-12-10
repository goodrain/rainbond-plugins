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
import React, { useEffect, useState, createContext, useRef } from 'react';
import { HashRouter as Router, Switch, Route } from 'react-router-dom';
// Modal 会被注入的代码所使用，请不要删除
import { ConfigProvider, Modal, Result, Button, Spin } from 'antd';
import zhCN from 'antd/lib/locale/zh_CN';
import enUS from 'antd/lib/locale/en_US';
import 'antd/dist/antd.less';
import { useTranslation } from 'react-i18next';
import _ from 'lodash';
import TaskOutput from '@/pages/taskOutput';
import { withBasePath } from '@/utils/basePath';
import { getRequestBasePath } from '@/utils/request';
import { AuthenticationState, authenticationStateForError, isRainbondManaged, loadAuthenticationMode } from '@/utils/hostSession';
import TaskHostOutput from '@/pages/taskOutput/host';
import { getAuthorizedDatasourceCates, Cate } from '@/components/AdvancedWrap';
import { GetProfile } from '@/services/account';
import { getBusiGroups, getDatasourceBriefList } from '@/services/common';
import { getLicense } from '@/components/AdvancedWrap';
import { getVersions } from '@/components/pageLayout/Version/services';
import { getCleanBusinessGroupIds, getDefaultBusinessGroupKey } from '@/components/BusinessGroup';
import { getN9eConfig } from '@/pages/siteSettings/services';
import { AlarmPermissionsProvider } from './components/AlarmWorkflow/Permissions';
import './components/menu/SideMenu/menu.less';
import Content from './routers';
import Empty from '../public/image/Empty.png';

// @ts-ignore
import useIsPlus from 'plus:/components/useIsPlus';
// @ts-ignore
import CustomerServiceFloatButton from 'plus:/components/CustomerServiceFloatButton';

import './App.less';
import './global.variable.less';

interface IProfile {
  admin?: boolean;
  nickname: string;
  role: string;
  roles: string[];
  username: string;
  email: string;
  phone: string;
  id: number;
  portrait: string;
  contacts: { string?: string };
}

interface Datasource {
  id: number;
  name: string;
  plugin_type: string;
}

export interface ICommonState {
  datasourceCateOptions: Cate[];
  groupedDatasourceList: {
    [index: string]: Datasource[];
  };
  datasourceList: Datasource[];
  setDatasourceList: (list: Datasource[]) => void;
  busiGroups: {
    name: string;
    id: number;
  }[];
  setBusiGroups: (groups: { name: string; id: number }[]) => void;
  curBusiId: number;
  setCurBusiId: (id: number) => void;
  businessGroup: {
    key?: string; // 业务组组件本身的key
    ids?: string; // 逗号分割 'id1,id2,id3'
    id?: number; // 叶子节点的id 用于兼容旧的代码
    isLeaf?: boolean;
  };
  businessGroupOnChange: (key: string) => void;
  profile: IProfile;
  setProfile: (profile: IProfile) => void;
  licenseRulesRemaining?: number;
  licenseExpireDays?: number;
  licenseExpired: boolean;
  versions: {
    version: string;
    github_verison: string;
    newVersion: boolean;
  };
  feats?: {
    fcBrain: boolean;
    plugins: any[];
  };
  isPlus: boolean;
  siteInfo?: { [index: string]: string };
  sideMenuBgMode: string;
  setSideMenuBgMode: (color: string) => void;
  darkMode: boolean;
  setDarkMode: (mode: boolean) => void;
}

// 可以匿名访问的路由 TODO: job-task output 应该也可以匿名访问
const anonymousRoutes = ['/login', '/callback', '/chart', '/dashboards/share/'];
// 判断是否是匿名访问的路由（HashRouter 下路由在 hash 中）
const hashPath = location.hash.replace(/^#/, '') || '/';
const anonymous = _.some(anonymousRoutes, (route) => hashPath.startsWith(route));
// 初始化数据 context

export const CommonStateContext = createContext({} as ICommonState);

function App() {
  const { t, i18n } = useTranslation();
  const isPlus = useIsPlus();
  const initialized = useRef(false);
  const [initializationError, setInitializationError] = useState<AuthenticationState | null>(null);
  const [initializationAttempt, setInitializationAttempt] = useState(0);
  const defaultBusinessGroupKey = getDefaultBusinessGroupKey();
  const [commonState, setCommonState] = useState<ICommonState>({
    datasourceCateOptions: [],
    groupedDatasourceList: {},
    datasourceList: [],
    setDatasourceList: (datasourceList) => {
      setCommonState((state) => ({ ...state, datasourceList, groupedDatasourceList: _.groupBy(datasourceList, 'plugin_type') }));
    },
    busiGroups: [],
    setBusiGroups: (busiGroups) => {
      setCommonState((state) => ({ ...state, busiGroups }));
    },
    curBusiId: window.localStorage.getItem('curBusiId') ? Number(window.localStorage.getItem('curBusiId')) : 0,
    setCurBusiId: (id: number) => {
      window.localStorage.setItem('curBusiId', String(id));
      setCommonState((state) => ({ ...state, curBusiId: id }));
    },
    businessGroup: {
      key: defaultBusinessGroupKey,
      ids: getCleanBusinessGroupIds(defaultBusinessGroupKey),
      id: _.map(_.split(getCleanBusinessGroupIds(defaultBusinessGroupKey), ','), _.toNumber)?.[0],
      isLeaf: !_.startsWith(defaultBusinessGroupKey, 'group,'),
    },
    businessGroupOnChange: (key: string) => {
      window.localStorage.setItem('businessGroupKey', key);
      const ids = getCleanBusinessGroupIds(key);
      setCommonState((state) => ({
        ...state,
        businessGroup: {
          key,
          ids,
          id: _.map(_.split(ids, ','), _.toNumber)?.[0],
          isLeaf: !_.startsWith(key, 'group,'),
        },
      }));
    },
    profile: {} as IProfile,
    setProfile: (profile: IProfile) => {
      setCommonState((state) => ({ ...state, profile }));
    },
    licenseExpired: false,
    versions: {
      version: '',
      github_verison: '',
      newVersion: false,
    },
    isPlus,
    sideMenuBgMode: localStorage.getItem('sideMenuBgMode') || 'theme',
    setSideMenuBgMode: (mode: string) => {
      window.localStorage.setItem('sideMenuBgMode', mode);
      setCommonState((state) => ({ ...state, sideMenuBgMode: mode }));
    },
    darkMode: localStorage.getItem('darkMode') === 'true',
    setDarkMode: (mode: boolean) => {
      window.localStorage.setItem('darkMode', String(mode));
      setCommonState((state) => ({ ...state, darkMode: mode }));
    },
  });

  useEffect(() => {
    const showAuthenticationError = (event: Event) => setInitializationError(authenticationStateForError({
      authState: (event as CustomEvent).detail,
    }));
    window.addEventListener('rainbond-auth-state', showAuthenticationError);
    return () => window.removeEventListener('rainbond-auth-state', showAuthenticationError);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const initialize = async () => {
        await loadAuthenticationMode(getRequestBasePath());
        const requireUser = !anonymous || isRainbondManaged();
        let profile;
        if (requireUser) ({ dat: profile } = await GetProfile());
        if (isRainbondManaged() && /^\/(login|callback)(\/|$)/.test(hashPath)) window.location.hash = '#/alert-rules';
        const iconLink = document.querySelector("link[rel~='icon']") as any;
        let siteInfo;
        const siteInfoStr = await getN9eConfig('site_info');
        if (siteInfoStr) {
          try {
            siteInfo = JSON.parse(siteInfoStr);
          } catch (_) {
            siteInfo = undefined;
          }
        }
        document.title = siteInfo?.page_title || 'Nightingale';
        if (iconLink) {
          iconLink.href = siteInfo?.favicon_url || withBasePath('/image/favicon.svg');
        }
        // 非匿名访问，需要初始化一些公共数据
        if (requireUser) {
          const { dat: busiGroups } = await getBusiGroups();
          const datasourceList = await getDatasourceBriefList();
          const { licenseRulesRemaining, licenseExpireDays, feats } = await getLicense(t);
          let versions = { version: '', github_verison: '', newVersion: false };
          if (!isPlus) {
            versions = await getVersions();
          }
          const defaultBusiId = commonState.curBusiId || busiGroups?.[0]?.id;
          window.localStorage.setItem('curBusiId', String(defaultBusiId));
          const defaultBusinessGroupKey = String(commonState.businessGroup.key || busiGroups?.[0]?.id || '');
          window.localStorage.setItem('businessGroupKey', defaultBusinessGroupKey);
          if (cancelled) return;
          initialized.current = true;
          setCommonState((state) => {
            return {
              ...state,
              profile,
              busiGroups,
              businessGroup: {
                key: defaultBusinessGroupKey,
                ids: getCleanBusinessGroupIds(defaultBusinessGroupKey),
                id: Number(getCleanBusinessGroupIds(defaultBusinessGroupKey)?.split(',')[0]) || undefined,
                isLeaf: !defaultBusinessGroupKey.startsWith('group,'),
              },
              // busiGroups: _.sortBy(busiGroups, 'name'),
              datasourceCateOptions: getAuthorizedDatasourceCates(feats, isPlus),
              groupedDatasourceList: _.groupBy(datasourceList, 'plugin_type'),
              datasourceList: datasourceList,
              curBusiId: defaultBusiId,
              licenseRulesRemaining,
              licenseExpireDays,
              licenseExpired: licenseExpireDays !== undefined && licenseExpireDays <= 0,
              versions,
              feats,
              siteInfo,
            };
          });
        } else {
          const curHashPath = location.hash.replace(/^#/, '') || '/';
          const datasourceList = !_.some(['/login', '/callback'], (route) => curHashPath.startsWith(route)) ? await getDatasourceBriefList() : [];
          if (cancelled) return;
          initialized.current = true;
          setCommonState((state) => {
            return {
              ...state,
              groupedDatasourceList: _.groupBy(datasourceList, 'plugin_type'),
              datasourceList: datasourceList,
              siteInfo,
            };
          });
        }
    };
    void initialize().catch((error) => {
      if (!cancelled) setInitializationError(authenticationStateForError(error));
    });
    return () => { cancelled = true; };
  }, [initializationAttempt]);

  useEffect(() => {
    const curHashPath = location.hash.replace(/^#/, '') || '/';
    if (!curHashPath.startsWith('/login')) {
      document.body.className = commonState.darkMode ? 'theme-dark' : 'theme-light';
      // TODO: 临时兼容 Class 组件的写法
      localStorage.setItem('n9e-dark-mode', _.toString(commonState.darkMode));
      window.dispatchEvent(new Event('n9e-dark-mode-update'));
    }
  }, [commonState.darkMode]);

  if (initializationError) {
    const messages = {
      expired: 'Rainbond 登录已失效，请返回 Rainbond 登录。',
      forbidden: '当前用户无权访问此集群的告警中心。',
      unsupported: '当前平台或告警版本不支持免登录，请升级后重试。',
      unavailable: '平台认证暂不可用，请稍后重试。',
    };
    return <Result
      status={initializationError === 'forbidden' ? '403' : 'warning'}
      title={messages[initializationError]}
      extra={initializationError === 'expired' ? <Button type="primary" href="/" target="_top">返回 Rainbond 登录</Button>
        : <Button onClick={() => {
          initialized.current = false;
          setInitializationError(null);
          setInitializationAttempt((attempt) => attempt + 1);
        }}>重试</Button>}
    />;
  }
  if (!initialized.current) {
    return <Spin tip="正在加载告警中心…" />;
  }
  const customizeRenderEmpty = () => (
    <div style={{ textAlign: 'center', padding: 24 }}>
      <img src={Empty} alt='' style={{ width: 180, height: 100 }} />
      <p style={{ fontSize: 12, color: '#A8A8A8' }}>-暂无数据-</p>
    </div>
  );
  return (
    <div className='App'>
      <CommonStateContext.Provider value={commonState}>
        <ConfigProvider renderEmpty={customizeRenderEmpty} locale={i18n.language == 'en_US' ? enUS : zhCN}>
          <AlarmPermissionsProvider>
            <Router>
              <Switch>
                <Route exact path='/job-task/:busiId/output/:taskId/:outputType' component={TaskOutput} />
                <Route exact path='/job-task/:busiId/output/:taskId/:host/:outputType' component={TaskHostOutput} />
                <>
                  <Content />
                </>
              </Switch>
            </Router>
          </AlarmPermissionsProvider>
        </ConfigProvider>
      </CommonStateContext.Provider>
      {/* {import.meta.env.VITE_IS_ENT !== 'true' && import.meta.env.VITE_IS_PRO === 'true' && <CustomerServiceFloatButton />} */}
    </div>
  );
}

export default App;
