import { Modal } from '@globalfishingwatch/ui-components/modal'

import { useYearEndSeen } from 'features/onboarding/onboarding.auto-open.hooks'

import styles from './YearEndModal.module.css'

const YEAR_END_URL = 'https://gfw-2026-year-end.joseangel.workers.dev/'

function YearEndModal() {
  const [, setSeen] = useYearEndSeen()

  return (
    <Modal
      isOpen
      header={false}
      ariaLabel="GFW 2026 year end"
      shouldCloseOnEsc
      className={styles.modal}
      contentClassName={styles.content}
      onClose={() => setSeen(true)}
    >
      <iframe
        className={styles.iframe}
        src={YEAR_END_URL}
        title="GFW 2026 year end"
        allow="autoplay; fullscreen"
      />
    </Modal>
  )
}

export default YearEndModal
