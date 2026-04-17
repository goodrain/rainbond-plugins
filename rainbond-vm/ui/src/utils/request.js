import axios from 'axios'
import Cookies from 'js-cookie'

const http = axios.create({
  baseURL: '',
  timeout: 10000,
})

http.interceptors.request.use(
  config => {
    const token = Cookies.get('token')
    if (token) {
      config.headers.authorization = `GRJWT ${token}`
    }
    return config;
  },
  error => {
    return Promise.reject(error);
  }
);

http.interceptors.response.use(
  response => {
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
