import sharp from 'sharp'

// A pixel counts as different when any RGB channel differs by more than this (0-255).
const PIXEL_DELTA = 32

export type ScreenshotDiff =
  | { sameSize: false; width: number; height: number; otherWidth: number; otherHeight: number }
  | {
      sameSize: true
      /** Share of pixels that differ, 0-1. */
      ratio: number
      /** Bounding box of all differing pixels, in device pixels; maxX is -1 when none differ. */
      box: { minX: number; minY: number; maxX: number; maxY: number }
      /** PNG: differing pixels in red over a faded copy of `expected`. */
      png: Buffer
    }

async function toRaw(png: Buffer) {
  return sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
}

/**
 * Pixel diff of two screenshots of the same size. Not Playwright's comparator (pixelmatch, not
 * exported), so its ratio is close to, not the same as, the one `toMatchSnapshot` checks.
 */
export async function diffScreenshots(expected: Buffer, actual: Buffer): Promise<ScreenshotDiff> {
  const [a, b] = await Promise.all([toRaw(expected), toRaw(actual)])
  const { width, height } = a.info
  if (width !== b.info.width || height !== b.info.height) {
    return { sameSize: false, width, height, otherWidth: b.info.width, otherHeight: b.info.height }
  }

  const diff = Buffer.alloc(width * height * 4)
  let changed = 0
  let [minX, minY, maxX, maxY] = [width, height, -1, -1]
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    const delta = Math.max(
      Math.abs(a.data[o] - b.data[o]),
      Math.abs(a.data[o + 1] - b.data[o + 1]),
      Math.abs(a.data[o + 2] - b.data[o + 2])
    )
    if (delta > PIXEL_DELTA) {
      changed++
      diff[o] = 255
      const [x, y] = [i % width, Math.floor(i / width)]
      ;[minX, minY, maxX, maxY] = [
        Math.min(minX, x),
        Math.min(minY, y),
        Math.max(maxX, x),
        Math.max(maxY, y),
      ]
    } else {
      const faded = 255 - (255 - (a.data[o] + a.data[o + 1] + a.data[o + 2]) / 3) / 4
      diff.fill(faded, o, o + 3)
    }
    diff[o + 3] = 255
  }

  const png = await sharp(diff, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer()
  return { sameSize: true, ratio: changed / (width * height), box: { minX, minY, maxX, maxY }, png }
}
