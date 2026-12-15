export interface TextItem { str: string; x: number; y: number; w: number; h: number }
export interface ExtractedPage { pageNo: number; width: number; height: number; hasText: boolean; text: string; items: TextItem[]; ocrUsed?: boolean }

/** Groups text items into lines (top to bottom, left to right). Items keep their x/y. */
export function toLines(items: TextItem[], tolerance = 2.5): TextItem[][] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x)
  const lines: TextItem[][] = []
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l[0].y - it.y) <= tolerance)
    if (line) line.push(it)
    else lines.push([it])
  }
  for (const l of lines) l.sort((a, b) => a.x - b.x)
  return lines.sort((a, b) => b[0].y - a[0].y)
}

/** Joins a line's items, inserting spaces where there is a visible gap. */
export function lineText(line: TextItem[]): string {
  let out = '', prevEnd: number | null = null
  for (const it of line) {
    if (prevEnd !== null) {
      const gap = it.x - prevEnd
      if (gap > 1.5 && !out.endsWith(' ') && !it.str.startsWith(' ')) out += gap > 12 ? '   ' : ' '
    }
    out += it.str
    prevEnd = it.x + it.w
  }
  return out.replace(/\s+$/, '')
}

