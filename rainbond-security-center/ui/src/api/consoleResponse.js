const unwrapConsolePayload = response => {
  const payload = response && response.data ? response.data : {}
  if (Number(payload.code) >= 400) {
    const error = new Error(payload.msg_show || payload.msg || 'request failed')
    error.response = {
      data: payload
    }
    throw error
  }
  return payload.data || payload
}

export {
  unwrapConsolePayload
}
