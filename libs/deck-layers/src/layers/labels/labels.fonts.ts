export const DECK_FONT = 'DeckFont'

const DECK_FONT_URL =
  "url('https://fonts.gstatic.com/s/roboto/v32/KFOlCnqEu92Fr1MmEU9fBBc4AMP6lQ.woff2')"

let deckFontLoad: Promise<boolean> | undefined

/**
 * Loads the font once per page: every `LabelLayer` (one per tile for basemap and bathymetry
 * labels) shares the promise. Resolves true once settled, even if loading failed.
 */
export function loadDeckFont(): Promise<boolean> {
  if (typeof document === 'undefined') {
    return Promise.resolve(false)
  }
  deckFontLoad ??= (async () => {
    const font = new FontFace(DECK_FONT, DECK_FONT_URL)
    try {
      await font.load()
      document.fonts.add(font)
    } catch (error) {
      console.error('Failed to load DeckFont', error)
    }
    return true
  })()
  return deckFontLoad
}
