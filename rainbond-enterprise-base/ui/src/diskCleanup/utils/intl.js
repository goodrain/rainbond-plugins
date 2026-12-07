import zh from '../locales/zh-CN.json'
import en from '../locales/en-US.json'
let current = 'zh'
export const configureLocale = locale => { current = locale }
export const t = (key, values = {}) => {
  const source = current === 'en' ? en : zh
  let text = source[`cleanupV2.${key}`] || zh[`cleanupV2.${key}`] || key
  Object.keys(values).forEach(name => { text = text.split(`{${name}}`).join(String(values[name])) })
  return text
}
