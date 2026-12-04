import flags from 'data/flags'
import i18n, { t } from 'features/i18n/i18n'

type Flag = { id: string; label: string }
export const getFlagById = (id: string, lng = i18n.language): Flag | undefined => {
  const flag = flags.find((f) => f.id === id)
  if (!flag || !lng) return flag
  return {
    ...flag,
    label: t((t) => t[id], { ns: 'flags', lng, defaultValue: flag.label }),
  }
}

export const getFlagsByIds = (ids: string[], lng = i18n.language): Flag[] =>
  ids.flatMap((id) => {
    const flag = getFlagById(id, lng)
    return flag || []
  })

const flagsByLng = new Map<string, Flag[]>()
export const getFlags = (lng = i18n.language): Flag[] => {
  const cached = flagsByLng.get(lng)
  if (cached) return cached
  const translated = flags.map((flag) => ({
    ...flag,
    label: t((t) => t[flag.id], { ns: 'flags', lng, defaultValue: flag.label }),
  }))
  // Don't cache before the 'flags' namespace loads, or the untranslated defaults stick for the session
  if (i18n.hasResourceBundle(lng, 'flags')) flagsByLng.set(lng, translated)
  return translated
}

export function cleanFlagState(flagState: string) {
  return flagState.replace(/,/g, '')
}
