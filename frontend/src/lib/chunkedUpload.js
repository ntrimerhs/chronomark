/* Large videos go up in parts.

   A two hour lecture is one to two gigabytes. Sent as a single request it needs
   as much free disk as the file (the framework spools the body before the
   handler runs), and a dropped connection means starting again from zero. Cut
   into 16 MB parts it needs neither: every request is small, a failed part is
   retried on its own, and the server remembers which parts already landed. */

import axios from 'axios'
import { API_BASE_URL } from '../config'

// Below this, one request is simpler and the server handles it fine.
const CHUNK_THRESHOLD = 32 * 1024 * 1024
const MAX_ATTEMPTS = 4

function sleep(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms)
  })
}

export function needsChunkedUpload(file) {
  if (!file) return false
  return file.size > CHUNK_THRESHOLD && (file.type || '').startsWith('video/')
}

export async function uploadVideoInParts({ file, onProgress }) {
  const { data: session } = await axios.post(
    `${API_BASE_URL}/api/upload/create`,
    {
      file_name: file.name,
      content_type: file.type || 'video/mp4',
      size: file.size,
    },
    { timeout: 30000 },
  )

  const partSize = session.part_size
  const totalParts = Math.ceil(file.size / partSize)
  let sent = 0

  for (let index = 0; index < totalParts; index += 1) {
    const start = index * partSize
    const blob = file.slice(start, Math.min(start + partSize, file.size))
    let attempt = 0

    for (;;) {
      try {
        await axios.put(
          `${API_BASE_URL}/api/upload/part?upload_id=${encodeURIComponent(session.upload_id)}&part=${index + 1}`,
          blob,
          {
            headers: { 'Content-Type': 'application/octet-stream' },
            // A slow connection on a large part must not hit the default timeout.
            timeout: 0,
          },
        )
        sent += blob.size
        onProgress?.(Math.min(99, Math.round((sent / file.size) * 100)))
        break
      } catch (error) {
        attempt += 1
        // A retry resumes this part, not the file: the parts before it are kept.
        if (attempt >= MAX_ATTEMPTS) throw error
        await sleep(1000 * attempt)
      }
    }
  }

  const { data } = await axios.post(
    `${API_BASE_URL}/api/upload/complete`,
    { upload_id: session.upload_id },
    { timeout: 120000 },
  )
  return data
}
