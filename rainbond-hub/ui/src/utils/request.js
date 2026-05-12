import axios from 'axios'
import Cookies from 'js-cookie'

const http = axios.create({
  baseURL: '',
  timeout: 30000,
})

http.interceptors.request.use(
  config => {
    const token = Cookies.get('token')
    if (token) {
      config.headers.authorization = `GRJWT ${token}`
    }
    return config
  },
  error => Promise.reject(error)
)

http.interceptors.response.use(
  response => ({
    data: response?.data || {},
    status: response.status,
    headers: response.headers || {},
  }),
  error => Promise.reject(error)
)

export default http
