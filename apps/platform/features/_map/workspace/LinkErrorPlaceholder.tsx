import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'

import { Button } from '@globalfishingwatch/ui-components'
import { ROUTE_PATHS } from '@platform/config/routes'

import ErrorPlaceholder from './ErrorPlaceholder'

import styles from './Workspace.module.css'

type LinkErrorPlaceholderProps = {
  /** Part of the link with the error, already translated */
  cause: string
  children?: ReactNode
}

export default function LinkErrorPlaceholder({ cause, children }: LinkErrorPlaceholderProps) {
  const { t } = useTranslation()
  return (
    <ErrorPlaceholder title={t((t) => t.errors.link, { cause })}>
      <div className={styles.linkErrorActions} data-testid="link-error">
        {children}
        {/* Reloads the page to drop the dates and coordinates already read from the link */}
        <Link to={ROUTE_PATHS.MAP} search={{}} reloadDocument>
          <Button type="secondary">{t((t) => t.errors.loadDefaultWorkspace)}</Button>
        </Link>
      </div>
    </ErrorPlaceholder>
  )
}
