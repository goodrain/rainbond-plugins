const defaultReportPageSize = 10
const reportPageSizeOptions = ['10', '20', '50']

const normalizeTotal = total => {
  const value = Number(total)
  return Number.isFinite(value) && value > 0 ? value : 0
}

const buildReportPagination = total => ({
  total: normalizeTotal(total),
  pageSize: defaultReportPageSize,
  pageSizeOptions: reportPageSizeOptions,
  showSizeChanger: true,
  hideOnSinglePage: true,
  showTotal: value => `共 ${value} 条`
})

export {
  buildReportPagination
}
