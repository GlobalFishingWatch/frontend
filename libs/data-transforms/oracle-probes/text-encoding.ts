import fc from '../../../node_modules/fast-check'
import { fixTextEncoding } from '../src/files/text-encoding.ts'
// What a Latin-1 (Windows-1252) CSV header looks like after being read as UTF-8
const misread = (s: string) =>
  new TextDecoder('utf-8').decode(Uint8Array.from([...s].map((c) => c.charCodeAt(0))))
for (const w of [
  'País',
  'Año',
  'Pavillón',
  'Profundidad (m)',
  'Situação',
  'Temperatura °C',
  'Größe',
  'Espécie',
]) {
  console.log(
    JSON.stringify(w),
    '→ misread',
    JSON.stringify(misread(w)),
    '→ fixed',
    JSON.stringify(fixTextEncoding(misread(w)))
  )
}
// Generated: words of ascii letters + one of the chars the function claims to repair
const accents = ['ç', 'é', 'ê', 'í', 'ó', 'ô', 'ú', 'ü', 'ñ', '°', 'ã']
const arb = fc
  .tuple(
    fc.stringMatching(/^[a-z]{1,6}$/),
    fc.constantFrom(...accents),
    fc.stringMatching(/^[a-z ]{0,6}$/)
  )
  .map(([a, c, b]) => a + c + b)
let n = 0,
  bad = 0
const examples: string[] = []
fc.assert(
  fc.property(arb, (w) => {
    n++
    const out = fixTextEncoding(misread(w))
    if (out !== w) {
      bad++
      if (examples.length < 4) examples.push(`${w} -> ${out}`)
    }
    return true
  }),
  { seed: 20261215, numRuns: 2000 }
)
console.log(`repaired wrongly: ${bad}/${n}`, examples)
// Non-mangled text with a genuine U+FFFD is also rewritten
console.log(JSON.stringify(fixTextEncoding('ok � here')))
