import { MAX_FILE_BYTES } from './collect'

/** Problems we can see before uploading anything. Returns a readable reason, or null. */
export async function precheck(file: File): Promise<string | null> {
  if (file.size === 0) return 'The file is empty'
  if (file.size > MAX_FILE_BYTES) return `Larger than 50 MB (${(file.size / 1048576).toFixed(1)} MB)`
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer())
  const text = new TextDecoder('latin1').decode(head)
  if (!text.includes('%PDF-')) return 'Not a real PDF (the file contents don’t match its name)'
  return null
}

export async function sha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Runs tasks with at most `limit` at a time. */
export async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  const queue = [...items]
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!)
  })
  await Promise.all(workers)
}
