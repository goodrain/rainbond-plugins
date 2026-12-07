import axios from 'axios'
import Cookies from 'js-cookie'
let hostToken
let localDevelopment = false
export const configureTransport = (token, local = false) => { hostToken = token; localDevelopment = local }
const http = axios.create({ timeout: 60000 })
http.interceptors.request.use(config => {
  if (!config.url.startsWith('/') || config.url.startsWith('//')) throw new Error('Only same-origin API paths are allowed')
  if (!__CLEANUP_STANDALONE__ && !localDevelopment) {
    const token = hostToken || Cookies.get('token')
    if (token) config.headers.Authorization = `GRJWT ${token}`
  }
  return config
})
export default http
