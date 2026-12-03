import { afterEach, describe, expect, it, vi } from 'vitest'

describe('loadDeckFont', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('adds the font once, however many label layers ask for it', async () => {
    const add = vi.fn()
    const FontFace = vi.fn(function () {
      return { load: async () => undefined }
    })
    vi.stubGlobal('document', { fonts: { add } })
    vi.stubGlobal('FontFace', FontFace)
    const { loadDeckFont } = await import('./labels.fonts')
    await expect(Promise.all([loadDeckFont(), loadDeckFont(), loadDeckFont()])).resolves.toEqual([
      true,
      true,
      true,
    ])
    expect(FontFace).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledTimes(1)
  })

  it('resolves false without a document (SSR)', async () => {
    const { loadDeckFont } = await import('./labels.fonts')
    await expect(loadDeckFont()).resolves.toBe(false)
  })
})
