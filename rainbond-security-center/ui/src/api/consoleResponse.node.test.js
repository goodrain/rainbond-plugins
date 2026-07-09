const assert = require('assert')
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const loadConsoleResponse = () => {
  const filename = path.join(__dirname, 'consoleResponse.js')
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/export\s*\{[\s\S]*?\}\s*$/, '')
  const sandbox = {
    module: { exports: {} },
    exports: {},
    Object
  }
  const script = new vm.Script(`${source}
module.exports = {
  unwrapConsolePayload
}`, { filename })
  script.runInNewContext(sandbox)
  return sandbox.module.exports
}

const { unwrapConsolePayload } = loadConsoleResponse()

assert.deepStrictEqual(
  unwrapConsolePayload({
    data: {
      code: 200,
      msg: 'success',
      msg_show: 'success',
      data: {
        list: [
          {
            name: 'securityContext'
          }
        ],
        bean: {}
      }
    }
  }),
  {
    list: [
      {
        name: 'securityContext'
      }
    ],
    bean: {}
  }
)

assert.deepStrictEqual(
  unwrapConsolePayload({
    data: {
      list: [
        {
          name: 'legacy'
        }
      ]
    }
  }),
  {
    list: [
      {
        name: 'legacy'
      }
    ]
  }
)

assert.throws(
  () => unwrapConsolePayload({
    data: {
      code: 500,
      msg: 'record already exist',
      msg_show: 'record already exist',
      data: {
        bean: {},
        list: []
      }
    }
  }),
  error => error &&
    error.message === 'record already exist' &&
    error.response &&
    error.response.data &&
    error.response.data.msg === 'record already exist'
)
