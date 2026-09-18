import axios from 'axios';
import Cookies from 'js-cookie';

let requestContext = {};

export function setRequestContext(context = {}) {
  requestContext = context || {};
}

function readCurrentUser() {
  return requestContext.currentUser || requestContext?.user?.currentUser || requestContext?.baseInfo?.currentUser || {};
}

function readRegionName() {
  return requestContext.regionName || requestContext?.baseInfo?.region_name || requestContext?.baseInfo?.regionName || requestContext?.match?.params?.regionID || '';
}

export function getRequestContextRegionName() {
  return readRegionName();
}

function readTeamName() {
  return requestContext.teamName || requestContext?.baseInfo?.team_name || requestContext?.baseInfo?.teamName || '';
}

const http = axios.create({
  baseURL: '',  // 你的API地址
  timeout: 10000,  // 请求超时时间
});

// 请求拦截器
http.interceptors.request.use(
  config => {
    const token = Cookies.get('token');
    config.headers = config.headers || {};
    if (token) {
      config.headers.authorization = `GRJWT ${token}`;
    }

    const currentUser = readCurrentUser();
    const userId = currentUser.user_id || currentUser.userId || currentUser.id;
    const username = currentUser.nick_name || currentUser.username || currentUser.name;
    const teamName = readTeamName();
    const regionName = readRegionName();

    if (userId && username && !config.headers['x-copilot-user-id']) {
      config.headers['x-copilot-tenant-id'] = 'local';
      config.headers['x-copilot-user-id'] = String(userId);
      config.headers['x-copilot-username'] = String(username);
      config.headers['x-copilot-source-system'] = 'rainbond-ui-plugin';
    }
    if (currentUser.is_enterprise_admin && !config.headers['x-copilot-roles']) {
      config.headers['x-copilot-roles'] = 'enterprise_admin';
    }
    if (teamName && !config.headers['x-team-name']) {
      config.headers['x-team-name'] = teamName;
    }
    if (regionName && !config.headers['x-region-name']) {
      config.headers['x-region-name'] = regionName;
    }
    return config;
  },
  error => {
    // 对请求错误做些什么
    return Promise.reject(error);
  }
);

// 响应拦截器
http.interceptors.response.use(
  response => {
    // 对响应数据做点什么
    const res = {
      data: response?.data || {},
      status: response.status
    }
    // 根据你的业务处理回调
    return res;
  },
  error => {
    return Promise.reject(error);
  }
);

export default http;
