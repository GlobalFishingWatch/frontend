import { useTranslation } from 'react-i18next'

import { Button } from '@globalfishingwatch/ui-components'

import type { LinkError } from 'router/link-errors'
import { getCanIgnoreLinkErrors } from 'router/link-errors'
import { useReplaceQueryParams } from 'router/routes.hook'

import LinkErrorPlaceholder from './LinkErrorPlaceholder'

export default function WorkspaceLinkError({ errors }: { errors: LinkError[] }) {
  const { t } = useTranslation()
  const { replaceQueryParams } = useReplaceQueryParams()
  const labels: Record<LinkError, string> = {
    layers: t((t) => t.errors.linkLayers),
    mapPosition: t((t) => t.errors.linkMapPosition),
    rulers: t((t) => t.errors.linkRulers),
    annotations: t((t) => t.errors.linkAnnotations),
  }

  return (
    <LinkErrorPlaceholder cause={errors.map((error) => labels[error]).join(', ')}>
      {getCanIgnoreLinkErrors(errors) && (
        <Button onClick={() => replaceQueryParams({ linkErrors: undefined })}>
          {t((t) => t.errors.linkErrorIgnore)}
        </Button>
      )}
    </LinkErrorPlaceholder>
  )
}
