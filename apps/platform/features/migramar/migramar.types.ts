export type MigramarRowYear =
  | '2000'
  | '2001'
  | '2002'
  | '2003'
  | '2004'
  | '2005'
  | '2006'
  | '2007'
  | '2008'
  | '2009'
  | '2010'
  | '2011'
  | '2012'
  | '2013'
  | '2014'
  | '2015'
  | '2016'
  | '2017'
  | '2018'
  | '2019'
  | '2020'
  | '2021'
  | '2022'
  | '2023'
  | '2024'
  | '2025'
  | '2026'

export type MigramarRow = {
  species: string
  indicator: string
  area: string
  /** analysis ids joined with `&`, e.g. `observado&predicho_por_modelo` */
  analysis: string
  /** model id when the analysis includes predicho_por_modelo */
  model?: string
  dispersion_type?: string
  baseline_years: string
  P10: string
  P25: string
  P50: string
  P75: string
  /** a number, or text like `<0.001` */
  significance_p_model: string
  estimated_initial_value: string
  estimated_final_value: string
  net_change_percent: string
  data_owner: string
  data_owner_website?: string
  contact_name?: string
  contact_email?: string
  description?: string
  downloadable?: string
  y_axis_en?: string
  y_axis_es?: string
} & Record<MigramarRowYear, string>

export type MigramarApiResponse = MigramarRow[] | { success: false; message: string }

export type MigramarSpecies = {
  id: string
  label_en: string
  label_es: string
  label_scientific: string
}

export type MigramarIndicator = {
  id: string
  label_en_long: string
  label_es_long: string
  label_en_short: string
  label_es_short: string
  description_en?: string
  description_es?: string
  y_axis_en?: string
  y_axis_es?: string
  /** 'TRUE' when a higher value is worse*/
  inverse?: string
}

export type MigramarDispersionType = {
  id: string
  label_en: string
  label_es: string
}

/** Area names in en/es, keyed by the polygon `id` property used in the data tab's `area` column */
export type MigramarArea = {
  id: string
  label_en: string
  label_es: string
  /** `MPA` or `Study Site`: which map layer has the polygon */
  type?: string
}

/** Statistical model of a data row (gamm, glm…), keyed by the data tab's `model` column */
export type MigramarModel = {
  id: string
  label_en: string
  label_es: string
  description_en?: string
  description_es?: string
}

/**
 * Analysis of a data row (observado, predicho_por_modelo, no_analisis), keyed by the data tab's
 * `analysis` column, which joins several with `&`
 */
export type MigramarAnalysis = MigramarModel

export type MigramarOptionsApiResponse =
  | {
      species: MigramarSpecies[]
      indicators: MigramarIndicator[]
      dispersionTypes: MigramarDispersionType[]
      areas: MigramarArea[]
      models: MigramarModel[]
      analyses: MigramarAnalysis[]
    }
  | { success: false; message: string }
