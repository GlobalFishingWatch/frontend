import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { getFiltersInDataview } from 'features/_map/dataviews/dataviews.filters'

import DatasetSchemaField from '../shared/DatasetSchemaField'

import styles from 'features/_map/workspace/shared/LayerPanel.module.css'

function VesselGroupFilterTags({ dataview }: { dataview: UrlDataviewInstance }) {
  const { filtersAllowed } = getFiltersInDataview(dataview)

  return (
    <div className={styles.filters}>
      {filtersAllowed.map(({ id, label }) => (
        <DatasetSchemaField key={id} dataview={dataview} field={id} label={label} />
      ))}
    </div>
  )
}

export default VesselGroupFilterTags
