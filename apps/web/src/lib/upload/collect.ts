import { unzipSync } from 'fflate'

export const MAX_FILE_BYTES = 50 * 1024 * 1024
export const MAX_ZIP_BYTES = 500 * 1024 * 1024

export interface Picked { file: File; path: string; detection?: import('@a-tax/parser').Detection | null; /** a name the person typed, used instead of the file's own */ name?: string }
export interface Skipped { name: string; reason: string }

const isZip = (f: File) => /\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed'
const isPdfName = (n: string) => /\.pdf$/i.test(n)
const junk = (p: string) => /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db)(\/|$)/.test(p) || /(^|\/)\._/.test(p)

/** Unpacks PDFs from a ZIP in the browser. Nothing is sent anywhere. */
export async function unzipPdfs(zip: File): Promise<{ picked: Picked[]; skipped: Skipped[] }> {
  if (zip.size > MAX_ZIP_BYTES) return { picked: [], skipped: [{ name: zip.name, reason: 'ZIP is larger than 500 MB. Split it into smaller ZIPs.' }] }
  const buf = new Uint8Array(await zip.arrayBuffer())
  // unzipSync, not fflate's async unzip: that one starts a Web Worker from a blob: URL, which the
  // site's security policy blocks, so ZIPs silently never opened on the live site
  await new Promise((r) => setTimeout(r, 0)) // let the page show "Reading…" first
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(buf, { filter: (f) => !junk(f.name) && (isPdfName(f.name) || isZipName(f.name)) && f.originalSize <= MAX_FILE_BYTES * 10 })
  } catch (e) {
    const m = (e as Error).message
    throw new Error(`Couldn’t open ${zip.name}: ${/encrypt/i.test(m) ? 'it is password-protected' : /compression/i.test(m) ? 'it uses a compression type browsers can’t open. Unzip it on your computer and upload the PDFs or the folder' : 'the ZIP looks damaged'}`)
  }
  const picked: Picked[] = [], skipped: Skipped[] = []
  if (!Object.keys(entries).some((k) => !k.endsWith('/'))) skipped.push({ name: zip.name, reason: 'no PDFs inside' })
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.endsWith('/')) continue
    const name = path.split('/').pop()!
    const file = new File([bytes.slice().buffer as ArrayBuffer], name, { type: isPdfName(name) ? 'application/pdf' : 'application/zip' })
    if (isZipName(name)) {
      const inner = await unzipPdfs(file)
      picked.push(...inner.picked.map((p) => ({ ...p, path: `${zip.name}/${path}/${p.path.split('/').slice(1).join('/')}` })))
      skipped.push(...inner.skipped)
    } else picked.push({ file, path: `${zip.name}/${path}` })
  }
  return { picked, skipped }
}
const isZipName = (n: string) => /\.zip$/i.test(n)

async function readEntry(entry: FileSystemEntry, prefix: string, out: Picked[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej))
    out.push({ file, path: prefix + file.name })
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader()
    // readEntries returns at most 100 entries per call, so keep reading until it's empty
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
      if (!batch.length) break
      for (const e of batch) await readEntry(e, `${prefix}${entry.name}/`, out)
    }
  }
}

/** Expands a drop or a file picker selection: folders are walked, ZIPs unpacked, non-PDFs reported
 * (or, with keepOthers, returned in `others` for the Documents library). */
export async function collect(source: DataTransfer | FileList | File[], opts: { keepOthers?: boolean } = {}): Promise<{ picked: Picked[]; skipped: Skipped[]; others: Picked[] }> {
  const raw: Picked[] = []
  if (typeof DataTransfer !== 'undefined' && source instanceof DataTransfer) {
    const entries = [...source.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean) as FileSystemEntry[]
    if (entries.length) for (const e of entries) await readEntry(e, '', raw)
    else for (const f of [...source.files]) raw.push({ file: f, path: f.name })
  } else {
    for (const f of Array.from(source as FileList | File[])) raw.push({ file: f, path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name })
  }
  const picked: Picked[] = [], skipped: Skipped[] = [], others: Picked[] = []
  for (const p of raw) {
    if (junk(p.path)) continue
    if (isZip(p.file)) {
      try { const z = await unzipPdfs(p.file); picked.push(...z.picked); skipped.push(...z.skipped) }
      catch (e) { skipped.push({ name: p.path, reason: (e as Error).message }) }
    } else if (isPdfName(p.file.name) || p.file.type === 'application/pdf') picked.push(p)
    else if (opts.keepOthers) others.push(p)
    else skipped.push({ name: p.path, reason: 'Not a PDF' })
  }
  return { picked, skipped, others }
}
