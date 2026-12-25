import { zipSync } from 'fflate'
import { supabase } from '@/lib/supabase'

/** A stored file to download: which private bucket, where in it, the name to save it as, and an optional folder for the ZIP. */
export interface DownloadItem { bucket: 'statements' | 'documents'; path: string; name: string; folder?: string }

async function fetchFile(it: DownloadItem): Promise<Uint8Array> {
  const { data, error } = await supabase.storage.from(it.bucket).download(it.path)
  if (error || !data) throw new Error(`Couldn’t download ${it.name}`)
  return new Uint8Array(await data.arrayBuffer())
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/** Names inside a ZIP must be unique: "a.pdf", "a (2).pdf", … Folder slashes become ZIP folders. */
export function zipNames(items: Pick<DownloadItem, 'name' | 'folder'>[]): string[] {
  const seen = new Map<string, number>()
  return items.map((it) => {
    const clean = (s: string) => s.replace(/[\\:*?"<>|]/g, '_').trim()
    const dir = it.folder ? it.folder.split('/').map((p) => clean(p)).filter(Boolean).join('/') + '/' : ''
    const full = dir + clean(it.name)
    const lower = full.toLowerCase()
    const n = (seen.get(lower) ?? 0) + 1
    seen.set(lower, n)
    if (n === 1) return full
    const m = /^(.*?)(\.[^./]+)?$/.exec(full)!
    return `${m[1]} (${n})${m[2] ?? ''}`
  })
}

/**
 * Downloads files straight from storage with the person's own access (nothing passes through a server).
 * "zip" bundles them into one file, keeping their folders; "separate" saves each one.
 * Returns the names that failed, so the rest still download.
 */
export async function downloadFiles(items: DownloadItem[], mode: 'zip' | 'separate', zipName: string, onProgress: (done: number) => void): Promise<string[]> {
  const failed: string[] = []
  if (mode === 'separate') {
    for (const [i, it] of items.entries()) {
      try {
        const bytes = await fetchFile(it)
        save(new Blob([bytes.slice().buffer as ArrayBuffer]), it.name)
        await new Promise((r) => setTimeout(r, 350)) // browsers drop downloads started too close together
      } catch { failed.push(it.name) }
      onProgress(i + 1)
    }
    return failed
  }
  const names = zipNames(items)
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {}
  for (const [i, it] of items.entries()) {
    try {
      // PDFs and photos are already compressed, so store them as-is
      entries[names[i]] = [await fetchFile(it), { level: /\.(pdf|jpe?g|png|heic|webp|zip|xlsx|docx)$/i.test(it.name) ? 0 : 6 }]
    } catch { failed.push(it.name) }
    onProgress(i + 1)
  }
  if (Object.keys(entries).length) save(new Blob([zipSync(entries).slice().buffer as ArrayBuffer], { type: 'application/zip' }), zipName)
  return failed
}
