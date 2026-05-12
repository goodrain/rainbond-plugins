import request from '../utils/request'
import { getBasePath } from '../utils/basePath'

const unwrap = response => response?.data?.data || {}

const encodeRepository = repository => {
  return `${repository || ''}`
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

export async function fetchImageHubStatus(baseInfo) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/imagehub/status`, {
    method: 'get',
  })
  return unwrap(response)
}

export async function fetchImages(baseInfo, params) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/images`, {
    method: 'get',
    params,
  })
  return unwrap(response)
}

export async function fetchImageDetail(baseInfo, repository, tag) {
  const response = await request(
    `${getBasePath(baseInfo)}/api/v1/images/${encodeRepository(repository)}/tags/${encodeURIComponent(tag)}`,
    {
      method: 'get',
    }
  )
  return unwrap(response)
}

export async function retagImage(baseInfo, repository, data) {
  const response = await request(
    `${getBasePath(baseInfo)}/api/v1/images/${encodeRepository(repository)}/retag`,
    {
      method: 'post',
      data,
    }
  )
  return unwrap(response)
}

export async function deleteImage(baseInfo, repository, tag) {
  const response = await request(
    `${getBasePath(baseInfo)}/api/v1/images/${encodeRepository(repository)}/tags/${encodeURIComponent(tag)}`,
    {
      method: 'delete',
    }
  )
  return unwrap(response)
}

export async function importImage(baseInfo, formData) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/images/import`, {
    method: 'post',
    data: formData,
  })
  return unwrap(response)
}

export async function exportImage(baseInfo, repository, tag) {
  return request(
    `${getBasePath(baseInfo)}/api/v1/images/${encodeRepository(repository)}/tags/${encodeURIComponent(tag)}/export`,
    {
      method: 'post',
      responseType: 'blob',
    }
  )
}

export async function exportImages(baseInfo, items) {
  return request(`${getBasePath(baseInfo)}/api/v1/images/export`, {
    method: 'post',
    data: {
      items,
    },
    responseType: 'blob',
  })
}

export async function createExportTask(baseInfo, items) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/export-tasks`, {
    method: 'post',
    data: {
      items,
    },
  })
  return unwrap(response)
}

export async function fetchExportTasks(baseInfo) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/export-tasks`, {
    method: 'get',
  })
  return response?.data?.data || []
}

export async function createImportPreview(baseInfo, formData, onUploadProgress) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/import-previews`, {
    method: 'post',
    data: formData,
    timeout: 0,
    onUploadProgress,
  })
  return unwrap(response)
}

export async function createImportTask(baseInfo, previewID) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/import-tasks`, {
    method: 'post',
    data: {
      previewID,
    },
  })
  return unwrap(response)
}

export async function fetchImportTasks(baseInfo) {
  const response = await request(`${getBasePath(baseInfo)}/api/v1/import-tasks`, {
    method: 'get',
  })
  return response?.data?.data || []
}

export async function downloadExportTask(baseInfo, taskId) {
  return request(`${getBasePath(baseInfo)}/api/v1/export-tasks/${encodeURIComponent(taskId)}/download`, {
    method: 'get',
    responseType: 'blob',
    timeout: 0,
  })
}
