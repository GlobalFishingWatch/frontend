import { createFileRoute } from '@tanstack/react-router'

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

export const Route = createFileRoute('/api/migramar/options')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { isSameOrigin, forbiddenResponse } = await import('server/api/utils/request')
        // Only the platform frontend reads these routes
        if (!isSameOrigin(request)) {
          return forbiddenResponse()
        }
        try {
          const { getMigramarOptions } = await import('server/api/migramar.server')
          const options = await getMigramarOptions()
          if (!options) {
            return Response.json(
              {
                success: false,
                message: 'Required sheets not found',
              } satisfies MigramarOptionsApiResponse,
              { status: 500 }
            )
          }
          return Response.json(options satisfies MigramarOptionsApiResponse)
        } catch (error: any) {
          console.error('Migramar options API error:', error.message)
          return Response.json(
            {
              success: false,
              message: 'Internal server error',
            } satisfies MigramarOptionsApiResponse,
            { status: 500 }
          )
        }
      },
    },
  },
})
