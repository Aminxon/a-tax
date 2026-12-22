import * as tus from 'tus-js-client'
import type { DetailedError } from 'tus-js-client'
import { supabase } from '@/lib/supabase'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
/** Supabase's guide sends resumable uploads to the project's storage host, with only the user's token. */
export function tusEndpoint(url: string): string {
  const m = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/i.exec(url.trim())
  return m ? `https://${m[1]}.storage.supabase.co/storage/v1/upload/resumable` : `${url.replace(/\/$/, '')}/storage/v1/upload/resumable`
}

/**
 * Uploads straight to Supabase Storage with the person's own session, in 6 MB chunks.
 * If the tab closes or the network drops, adding the same file again resumes where it stopped.
 */
export interface UploadTarget { bucket: string; contentType: string }
const STATEMENT: UploadTarget = { bucket: 'statements', contentType: 'application/pdf' }

export function tusUpload(file: File, objectName: string, onProgress: (pct: number) => void, signal: AbortSignal, target: UploadTarget = STATEMENT): Promise<void> {
  return new Promise(async (resolve, reject) => {
    const { data } = await supabase.auth.getSession()
    if (!data.session) return reject(new Error('Your session expired. Sign in again.'))
    const upload = new tus.Upload(file, {
      endpoint: tusEndpoint(SUPABASE_URL),
      retryDelays: [0, 1000, 3000, 5000, 10000, 20000],
      // no apikey header: a new-style publishable key isn't a JWT, and Storage tries to read it as one ("Invalid Compact JWS")
      headers: { authorization: `Bearer ${data.session.access_token}`, 'x-upsert': 'false' },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      chunkSize: 6 * 1024 * 1024, // Supabase requires exactly 6 MB chunks
      metadata: { bucketName: target.bucket, objectName, contentType: target.contentType, cacheControl: '3600' },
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
        // Storage explains itself in the body, e.g. {"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy"}
        let why = ''
        try { why = (JSON.parse(body) as { message?: string }).message ?? '' } catch { why = body.slice(0, 200) }
        if (/row-level security/i.test(why)) return reject(new Error('Storage refused the file (no permission for this upload). Refresh the page and retry; if it keeps happening, sign out and back in.'))
        if (/jwt|token|signature/i.test(why)) return reject(new Error('Your sign-in has expired. Sign out, sign back in, then retry.'))
        if (/bucket not found/i.test(why)) return reject(new Error('The storage bucket is missing. Run the latest setup.sql in Supabase, then retry.'))
        if (/mime|content type/i.test(why)) return reject(new Error(target.bucket === 'statements' ? 'Storage only accepts PDF files here.' : 'Storage doesn’t accept this kind of file.'))
        reject(new Error(status ? `Storage rejected the upload (${status}${why ? `: ${why}` : ''}).` : 'The upload couldn’t reach storage. Check your connection and retry.'))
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

/**
 * Uploads a statement in one request through the official Supabase client, which handles every
 * key type. Every file goes this way (the 50 MB limit is enforced first): the resumable endpoint
 * rejected sign-in tokens on projects using the new key system ("400: Invalid Compact JWS"),
 * so files over 6 MB failed while smaller ones worked.
 */
export function uploadStatement(file: File, objectName: string, onProgress: (pct: number) => void, signal: AbortSignal): Promise<void> {
  return uploadFile(file, objectName, onProgress, signal, STATEMENT)
}

/** Same as uploadStatement, for any private bucket and file type (the Documents library). */
export async function uploadFile(file: File, objectName: string, onProgress: (pct: number) => void, signal: AbortSignal, target: UploadTarget): Promise<void> {
  if (file.size > 50 * 1024 * 1024) throw new Error('The file is too large for storage (50 MB limit).')
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
  onProgress(5)
  const { error } = await supabase.storage.from(target.bucket).upload(objectName, file, { contentType: target.contentType, upsert: false, cacheControl: '3600' })
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
  if (error) {
    const msg = error.message ?? ''
    if (/jws|jwt|token|signature/i.test(msg)) throw new Error('Your sign-in has expired. Sign out, sign back in, then retry.')
    if (/already exists|duplicate/i.test(msg)) { onProgress(100); return } // finished on an earlier try
    if (/row-level security/i.test(msg)) throw new Error('Storage refused the file (no permission for this upload). Refresh the page and retry; if it keeps happening, sign out and back in.')
    if (/payload too large|maximum allowed size/i.test(msg)) throw new Error('The file is too large for storage (50 MB limit).')
    if (/bucket not found/i.test(msg)) throw new Error('The storage bucket is missing. Run the latest database update in Supabase, then retry.')
    if (/mime|content type/i.test(msg)) throw new Error('Storage doesn’t accept this kind of file.')
    throw new Error(`Storage rejected the upload: ${msg}`)
  }
  onProgress(100)
}
