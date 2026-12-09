import { Fragment, useMemo, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import { GUEST_USER_TYPE } from '@globalfishingwatch/api-client'
import { Button } from '@globalfishingwatch/ui-components/button'
import { Icon } from '@globalfishingwatch/ui-components/icon'
import { Modal } from '@globalfishingwatch/ui-components/modal'
import { Spinner } from '@globalfishingwatch/ui-components/spinner'
import { Tooltip } from '@globalfishingwatch/ui-components/tooltip'

import ambassadorImg from 'assets/images/badges/ambassador.webp'
import ambassadorPlaceholderImg from 'assets/images/badges/ambassador-placeholder.webp'
import fixerImg from 'assets/images/badges/fixer.webp'
import fixerPlaceholderImg from 'assets/images/badges/fixer-placeholder.webp'
import impactReporterImg from 'assets/images/badges/impact-reporter.webp'
import impactReporterPlaceholderImg from 'assets/images/badges/impact-reporter-placeholder.webp'
import presenterImg from 'assets/images/badges/presenter.webp'
import presenterPlaceholderImg from 'assets/images/badges/presenter-placeholder.webp'
import teacherImg from 'assets/images/badges/teacher.webp'
import teacherPlaceholderImg from 'assets/images/badges/teacher-placeholder.webp'
import { SUPPORT_EMAIL } from 'data/map/config'
import LogoutButton from 'features/_user/LogoutButton'
import {
  selectIsGFWUser,
  selectUserData,
  selectUserLogged,
} from 'features/_user/selectors/user.selectors'
import SettingsButton from 'features/_user/SettingsButton'
import { useYearEndSeen } from 'features/onboarding/onboarding.auto-open.hooks'

import { selectGroupsWithoutDatasetPermission } from './selectors/user.groups.selectors'
import {
  selectHasAmbassadorBadge,
  selectHasFeedbackProviderBadge,
  selectHasImpactReporterBadge,
  selectHasPresenterBadge,
  selectHasTeacherBadge,
  selectUserGroupsClean,
} from './selectors/user.permissions.selectors'

import styles from './User.module.css'

type Badge = 'ambassador' | 'fixer' | 'presenter' | 'teacher' | 'impactReporter'
type BadgeInfo = { image: string; placeholder: string; userHasIt: boolean }

function UserInfo() {
  const { t } = useTranslation()
  const userLogged = useSelector(selectUserLogged)
  const isGFWUser = useSelector(selectIsGFWUser)
  const [, setYearEndSeen] = useYearEndSeen()
  const userData = useSelector(selectUserData)
  const userGroups = useSelector(selectUserGroupsClean)
  const groupsWithoutDatasetPermission = useSelector(selectGroupsWithoutDatasetPermission)
  const hasAmbassadorBadge = useSelector(selectHasAmbassadorBadge)
  const hasFeedbackProviderBadge = useSelector(selectHasFeedbackProviderBadge)
  const hasPresenterBadge = useSelector(selectHasPresenterBadge)
  const hasTeacherBadge = useSelector(selectHasTeacherBadge)
  const hasImpactReporterBadge = useSelector(selectHasImpactReporterBadge)
  const [badgeSelected, setBadgeSelected] = useState<Badge>()

  const badgesModalOpen = badgeSelected !== undefined

  const onBadgeClick = (badge: Badge) => {
    setBadgeSelected(badge)
  }
  const onBadgeModalClose = () => {
    setBadgeSelected(undefined)
  }

  const BADGES: Record<Badge, BadgeInfo> = useMemo(
    () => ({
      presenter: {
        image: presenterImg,
        placeholder: presenterPlaceholderImg,
        userHasIt: hasPresenterBadge,
      },
      teacher: {
        image: teacherImg,
        placeholder: teacherPlaceholderImg,
        userHasIt: hasTeacherBadge,
      },
      fixer: {
        image: fixerImg,
        placeholder: fixerPlaceholderImg,
        userHasIt: hasFeedbackProviderBadge,
      },
      ambassador: {
        image: ambassadorImg,
        placeholder: ambassadorPlaceholderImg,
        userHasIt: hasAmbassadorBadge,
      },
      impactReporter: {
        image: impactReporterImg,
        placeholder: impactReporterPlaceholderImg,
        userHasIt: hasImpactReporterBadge,
      },
    }),
    [
      hasAmbassadorBadge,
      hasFeedbackProviderBadge,
      hasImpactReporterBadge,
      hasPresenterBadge,
      hasTeacherBadge,
    ]
  )

  if (!userLogged || !userData) return null

  if (!userLogged || !userData || userData?.type === GUEST_USER_TYPE) {
    return (
      <div className={styles.container}>
        <Spinner />
      </div>
    )
  }

  return (
    <div>
      <div className={styles.views}>
        <div className={styles.viewsHeader}>
          <div>
            <p>{`${userData.firstName} ${userData.lastName || ''}`}</p>
            <p className={styles.secondary}>{userData.email}</p>
          </div>
          <div className={styles.buttonContainer}>
            <SettingsButton />
            <LogoutButton />
          </div>
        </div>
        <div className={styles.row}>
          <label>{t((t) => t.user.groups)}</label>
          {userGroups && (
            <ul className={styles.groups}>
              {userGroups.map((group, index) => (
                <li key={group} className={styles.group}>
                  {group}
                  {groupsWithoutDatasetPermission.includes(group) && (
                    <Tooltip content={t((t) => t.user.groupDatasetPermissionMissing)}>
                      <span className={styles.groupWarning}>
                        <Icon icon="warning" type="warning" />
                      </span>
                    </Tooltip>
                  )}
                  {index < userGroups.length - 1 && <span>, </span>}
                </li>
              ))}
            </ul>
          )}
          <p className={styles.missingGroup}>
            <Trans i18nKey={(t) => t.user.groupMissing}>
              Do you belong to a user group that doesn’t appear here?{' '}
              <a
                className={styles.link}
                href={`mailto:${SUPPORT_EMAIL}?subject=Requesting access in user group`}
              >
                Request access
              </a>
            </Trans>
          </p>
        </div>
        {isGFWUser && (
          <Fragment>
            <div className={styles.row}>
              <label>{t((t) => t.user.gfwBadges)}</label>
              <ul className={styles.badges}>
                {Object.entries(BADGES).map((entry) => {
                  const [badgeKey, badgeInfo] = entry as [Badge, BadgeInfo]
                  return (
                    <li key={badgeKey} className={styles.badge}>
                      {badgeInfo.userHasIt ? (
                        <Tooltip content={t((t) => t.common.seeMore)}>
                          <button
                            onClick={badgeInfo.userHasIt ? () => onBadgeClick(badgeKey) : undefined}
                          >
                            <img src={BADGES[badgeKey].image} alt="" />
                          </button>
                        </Tooltip>
                      ) : (
                        <img src={BADGES[badgeKey].placeholder} alt="" />
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
            <div className={styles.row}>
              <Button type="secondary" onClick={() => setYearEndSeen(false)}>
                Watch 2026 year end
              </Button>
            </div>
            <Modal
              isOpen={badgesModalOpen}
              title={t((t) => t.user.badges[badgeSelected!].title, {
                defaultValue: '',
              })}
              onClose={onBadgeModalClose}
              contentClassName={styles.badgeModalContent}
              shouldCloseOnEsc
            >
              <Fragment>
                {badgeSelected && <img src={BADGES[badgeSelected].image} alt="" />}
                <span>
                  {t((t) => t.user.badges[badgeSelected!].description, {
                    defaultValue: '',
                  })}
                </span>
              </Fragment>
            </Modal>
          </Fragment>
        )}
      </div>
    </div>
  )
}

export default UserInfo
