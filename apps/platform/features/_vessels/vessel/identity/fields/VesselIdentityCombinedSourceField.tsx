/* eslint-disable jsx-a11y-x/no-noninteractive-element-interactions */
import { Fragment, useCallback, useState } from 'react'
import { useSelector } from 'react-redux'

import { type VesselInfo } from '@globalfishingwatch/api-types'
import { Icon } from '@globalfishingwatch/ui-components'

import { selectIsGFWUser, selectIsJACUser } from 'features/_user/selectors/user.selectors'
import type { VesselLastIdentity } from 'features/_vessels/search/search.slice'
import { getIsCombinedSourceInTimerange } from 'features/_vessels/vessel/identity/fields/vessel-identity.utils'
import VesselIdentityField from 'features/_vessels/vessel/identity/fields/VesselIdentityField'
import VesselIdentityGFWExtendedGeartype from 'features/_vessels/vessel/identity/fields/VesselIdentityGFWExtendedGeartype'
import VesselIdentityGFWExtendedVesseltype from 'features/_vessels/vessel/identity/fields/VesselIdentityGFWExtendedVesseltype'
import { formatInfoField } from 'utils/info'

import styles from '../VesselIdentity.module.css'

type VesselIdentityCombinedSourceFieldProps = {
  identity: VesselLastIdentity
  property: keyof Pick<VesselInfo, 'geartypes' | 'shiptypes'>
}
const VesselIdentityCombinedSourceField = ({
  identity,
  property,
}: VesselIdentityCombinedSourceFieldProps) => {
  const isGFWUser = useSelector(selectIsGFWUser)
  const isJACUser = useSelector(selectIsJACUser)
  const [geartypesExpanded, setGeartypesExpanded] = useState<number | null>(null)
  const [vesseltypesExpanded, setVesseltypesExpanded] = useState<number | null>(null)
  const combinedSource = identity?.combinedSourcesInfo?.[property]

  const toggleGearTypesExpanded = useCallback(
    (index: number) => {
      setGeartypesExpanded(geartypesExpanded === index ? null : index)
    },
    [geartypesExpanded]
  )

  const toggleVesselTypesExpanded = useCallback(
    (index: number) => {
      setVesseltypesExpanded(vesseltypesExpanded === index ? null : index)
    },
    [vesseltypesExpanded]
  )

  if (!combinedSource) {
    return identity[property] ? (
      <VesselIdentityField value={formatInfoField(identity[property], property) as string} />
    ) : null
  }

  return (
    <ul>
      {[...combinedSource]
        .sort((a, b) => (a.yearTo < b.yearTo ? 1 : -1))
        .map((source, index) => {
          const { yearTo, yearFrom, name } = source
          const isCombinedSourceInTimerange = getIsCombinedSourceInTimerange(identity, source)

          if (!isCombinedSourceInTimerange) {
            return null
          }

          const dates = yearTo === yearFrom ? yearTo : `${yearFrom} - ${yearTo}`
          const Component = (
            <Fragment>
              <VesselIdentityField value={formatInfoField(name, property) as string} />{' '}
              <span className={styles.secondary}>({dates})</span>
            </Fragment>
          )

          if ((isGFWUser || isJACUser) && property === 'geartypes') {
            return (
              <Fragment key={index}>
                <li onClick={() => toggleGearTypesExpanded(index)} className={styles.expandable}>
                  {Component}
                  <Icon
                    className={styles.expandIcon}
                    icon={geartypesExpanded === index ? 'arrow-top' : 'arrow-down'}
                  />
                </li>
                {geartypesExpanded === index && (
                  <VesselIdentityGFWExtendedGeartype identity={identity} sourceIndex={index} />
                )}
              </Fragment>
            )
          }

          if ((isGFWUser || isJACUser) && property === 'shiptypes') {
            return (
              <Fragment key={index}>
                <li onClick={() => toggleVesselTypesExpanded(index)} className={styles.expandable}>
                  {Component}
                  <Icon
                    className={styles.expandIcon}
                    icon={vesseltypesExpanded === index ? 'arrow-top' : 'arrow-down'}
                  />
                </li>
                {vesseltypesExpanded === index && (
                  <VesselIdentityGFWExtendedVesseltype identity={identity} sourceIndex={index} />
                )}
              </Fragment>
            )
          }

          return <li key={index}>{Component}</li>
        })}
    </ul>
  )
}

export default VesselIdentityCombinedSourceField
