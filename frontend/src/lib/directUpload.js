/* The browser puts the lecture in the bucket itself.

   The server-proxied path (chunkedUpload.js) already avoids spooling to disk,
   but every byte still crosses the VPS twice-ish: up from the reader, on to R2.
   The VPS is the slow half, and it carries the whole file serially.

   Here the API signs one PUT per part and the browser sends four at a time
   straight to R2. The API sees only a handful of tiny JSON calls: create, a
   handful of signing requests while the transfer runs, complete. A dropped part
   is retried on its own, and if the bucket refuses the browser for any reason
   ChatHome falls back to the proxied path, which still works. */

import axios from 'axios'
import { API_BASE_URL } from '../config'

// Below this, one request is simpler and the server handles it fine. Above it,
// the file is big enough that parallelism and per-part retries are worth it.
const DIRECT_THRESHOLD = 32 * 1024 * 1024

// Four parts at a time: enough to saturate a normal uplink without making a
// slow connection fight itself.
const PARALLEL_PARTS = 4

const MAX_ATTEMPTS = 4
const PART_BATCH = 8

function sleep(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function needsDirectUpload(file) {
  if (!file) return false
  return file.size > DIRECT_THRESHOLD
}

async function abortQuietly(uploadId) {
  try {
    await axios.post(
      `${API_BASE_URL}/api/upload/direct/abort`,
      { upload_id: uploadId },
      { timeout: 20000 },
    )
  } catch (error) {
    console.warn('[Upload] could not abort the direct upload', error)
  }
}

export async function uploadVideoDirect({ file, onProgress }) {
  const { data: opened } = await axios.post(
    `${API_BASE_URL}/api/upload/direct/create`,
    {
      file_name: file.name,
      content_type: file.type || 'video/mp4',
      size: file.size,
    },
    { timeout: 30000 },
  )

  const uploadId = opened.upload_id
  const partSize = opened.part_size
  const partCount = Math.max(1, Math.ceil(file.size / partSize))

  try {
    return await sendParts({ file, uploadId, partSize, partCount, onProgress })
  } catch (error) {
    // Half an upload in the bucket still costs storage; drop it before the
    // caller decides what to do next.
    await abortQuietly(uploadId)
    throw error
  }
}

async function sendParts({ file, uploadId, partSize, partCount, onProgress }) {
  const etags = new Map()
  const urlCache = new Map()
  const queue = []
  for (let number = 1; number <= partCount; number += 1) queue.push(number)

  let sent = 0
  let failed = null

  const report = () => {
    onProgress?.(Math.min(99, Math.round((sent / file.size) * 100)))
  }

  /* One signing call brings back a batch of URLs: asking per part would add a
     round trip to every 32 MB for no reason. A URL is used once and dropped --
     requesting a fresh one is cheaper than reasoning about expiry. */
  async function urlFor(number) {
    const cached = urlCache.get(number)
    if (cached) {
      urlCache.delete(number)
      return cached
    }
    const count = Math.min(PART_BATCH, partCount - number + 1)
    const { data } = await axios.get(`${API_BASE_URL}/api/upload/direct/parts`, {
      params: { upload_id: uploadId, from: number, count },
      timeout: 30000,
    })
    for (const entry of data.parts || []) {
      if (entry.part !== number) urlCache.set(entry.part, entry.url)
    }
    const mine = (data.parts || []).find((entry) => entry.part === number)
    if (!mine) throw new Error(`The server did not sign part ${number}`)
    return mine.url
  }

  async function sendOne(number) {
    const start = (number - 1) * partSize
    const end = Math.min(start + partSize, file.size)
    // A Blob built from the slice carries no type, so the request goes out
    // without a Content-Type the bucket never asked for.
    const body = new Blob([file.slice(start, end)])

    for (let attempt = 1; ; attempt += 1) {
      try {
        const url = await urlFor(number)
        const response = await fetch(url, { method: 'PUT', body })
        if (!response.ok) {
          const text = await response.text().catch(() => '')
          throw new Error(`Part ${number} was refused: HTTP ${response.status} ${text.slice(0, 120)}`)
        }
        etags.set(number, response.headers.get('ETag'))
        sent += body.size
        report()
        return
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS) throw error
        // A retry resumes this one part. The parts already in the bucket stay.
        await sleep(700 * attempt * attempt)
      }
    }
  }

  async function worker() {
    for (;;) {
      if (failed) return
      const number = queue.shift()
      if (!number) return
      try {
        await sendOne(number)
      } catch (error) {
        failed = failed || error
        return
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(PARALLEL_PARTS, partCount) }, () => worker()),
  )
  if (failed) throw failed

  const parts = [...etags.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([part, etag]) => ({ part, etag: etag || '' }))
  if (parts.length !== partCount) {
    throw new Error(`Only ${parts.length} of ${partCount} parts arrived`)
  }

  const { data } = await axios.post(
    `${API_BASE_URL}/api/upload/direct/complete`,
    { upload_id: uploadId, parts },
    { timeout: 180000 },
  )
  return data
}
