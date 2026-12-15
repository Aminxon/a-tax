import type { DetailedError } from 'tus-js-client'
import { supabase } from '@/lib/supabase'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY as string

/**
 * Uploads straight to Supabase Storage with the person's own session, in 6 MB chunks.
 * If the tab closes or the network drops, adding the same file again resumes where it stopped.
 */
export function tusUpload(file: File, objectName: string, onProgress: (pct: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise(async (resolve, reject) => {
    const tus = await import('tus-js-client') // downloaded with the first upload
    const { data } = await supabase.auth.getSession()
    if (!data.session) return reject(new Error('Your session expired. Sign in again.'))
    const upload = new tus.Upload(file, {
      endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`,
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000],
      headers: { authorization: `Bearer ${data.session.access_token}`, apikey: ANON, 'x-upsert': 'false' },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      chunkSize: 6 * 1024 * 1024, // Supabase requires exactly 6 MB chunks
      metadata: { bucketName: 'statements', objectName, contentType: 'application/pdf', cacheControl: '3600' },
      onBeforeRequest: async (req) => {
        // long batches can outlive a token; always send a fresh one
        const s = await supabase.auth.getSession()
        if (s.data.session) req.setHeader('authorization', `Bearer ${s.data.session.access_token}`)
      },
      onError: (err) => {
        const status = (err as DetailedError).originalResponse?.getStatus?.()
        const body = (err as DetailedError).originalResponse?.getBody?.() ?? ''
        if (status === 409 || /already exists/i.test(body)) return resolve() // finished on an earlier try
        if (status === 403) return reject(new Error('Storage refused the file. Your access may have changed; refresh and try again.'))
        if (status === 413) return reject(new Error('The file is too large for storage (50 MB limit).'))
        reject(new Error(`Upload failed${status ? ` (${status})` : ''}. Check your connection and retry.`))
      },
      onProgress: (sent, total) => onProgress(Math.round((sent / total) * 100)),
      onSuccess: () => resolve(),
    })
    signal.addEventListener('abort', () => { void upload.abort(); reject(new DOMException('Cancelled', 'AbortError')) })
    const previous = await upload.findPreviousUploads()
    if (previous.length) upload.resumeFromPreviousUpload(previous[0])
    upload.start()
  })
}
