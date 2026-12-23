import { useTranslation } from 'react-i18next'

import type { Locale } from 'types'

import i18n from './i18n'
import { toContentLocale } from './i18n.config'

type I18Number = string | number
type I18NumberOptions =
  | Locale
  | (Intl.NumberFormatOptions & {
      locale?: Locale
      unit?: string
      unitDisplay?: 'long' | 'short' | 'narrow'
      notation?: 'standard' | 'scientific' | 'engineering' | 'compact'
    })

export const formatI18nNumber = (
  number: I18Number,
  options: I18NumberOptions = i18n.language as Locale
) => {
  const locale = typeof options === 'object' ? options.locale || i18n.language : options
  const parsedNumber = number === 'string' ? parseFloat(number) : (number as number)
  try {
    return new Intl.NumberFormat(toContentLocale(locale), {
      maximumFractionDigits: 2,
      ...(typeof options === 'object' && { ...options }),
    }).format(parsedNumber)
  } catch (e: any) {
    console.warn(e)
    return number
  }
}

/** Size of a grid cell from its area in m² */
export const formatI18nGridArea = (gridArea: number) => {
  const isSquareKm = gridArea > 50000
  const area = formatI18nNumber(isSquareKm ? gridArea / 1000000 : gridArea, {
    style: 'unit',
    unit: isSquareKm ? 'kilometer' : 'meter',
    unitDisplay: 'short',
  })
  return `${area}²`
}

export const useI18nNumber = (number: I18Number) => {
  const { i18n } = useTranslation()
  return formatI18nNumber(number, i18n.language as Locale)
}
