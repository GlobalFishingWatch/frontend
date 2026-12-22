import { describe, expect, it } from 'vitest'

import { parseWorkspace, stringifyWorkspace } from '@globalfishingwatch/dataviews-client'

import { getCanIgnoreLinkErrors, getLinkErrors } from './link-errors'
import { validateRootSearchParams } from './routes.search'

const getErrors = (url: string) => getLinkErrors(parseWorkspace(url).urlIssues)

describe('getLinkErrors', () => {
  it.each([
    ['zoom=abc&latitude=foo', ['mapPosition']],
    ['dvIn=foo', ['layers']],
    ['dvIn[0][id]=a&dvIn[1][foo]=b', ['layers']],
    ['dvIn[0][id]=a&dvIn[0][cfg][breaks][0]=x', ['layers']],
    ['mR=foo&mA=foo&zoom=abc', ['mapPosition', 'rulers', 'annotations']],
    ['rVP=foo', []],
    ['zoom=3&latitude=1', []],
  ])('classifies %s', (url, expected) => {
    expect(getErrors(url)).toEqual(expected)
  })

  it('only ignores annotations and rulers', () => {
    expect(getCanIgnoreLinkErrors(['rulers', 'annotations'])).toBe(true)
    expect(getCanIgnoreLinkErrors(['rulers', 'layers'])).toBe(false)
    expect(getCanIgnoreLinkErrors(['mapPosition'])).toBe(false)
  })

  it('survives the rewrite of the url', () => {
    const linkErrors = getErrors('dvIn=foo&zoom=abc')
    const url = stringifyWorkspace({ linkErrors } as Parameters<typeof stringifyWorkspace>[0])
    expect(validateRootSearchParams(parseWorkspace(url)).linkErrors).toEqual(linkErrors)
  })

  it('ignores unknown errors in the url', () => {
    const search = validateRootSearchParams(parseWorkspace('linkErrors[0]=foo'))
    expect(search.linkErrors).toBeUndefined()
  })
})
