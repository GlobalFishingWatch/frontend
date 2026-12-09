import { createFileRoute } from '@tanstack/react-router'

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
  scenario: string
  analysis: string
  baseline_years: string
  baseline_value: string
  P10: string
  P25: string
  P50: string
  P75: string
  significance_p: string
  Estimated_initial_value: string
  Estimated_final_value: string
  Net_percent_range: string
  data_owner: string
  data_owner_website?: string
  contact_website?: string
  contact_name?: string
  contact_email?: string
  Comments?: string
  dispersion_type?: string
  y_axis_en?: string
  y_axis_es?: string
} & Record<MigramarRowYear, string>

export type MigramarApiResponse = MigramarRow[] | { success: false; message: string }

export const Route = createFileRoute('/api/migramar/$areaId')({
  server: {
    handlers: {
      GET: async ({ request, params }: { request: Request; params: { areaId: string } }) => {
        const { isSameOrigin, forbiddenResponse } = await import('server/api/utils/request')
        // Only the platform frontend reads these routes
        if (!isSameOrigin(request)) {
          return forbiddenResponse()
        }
        const { areaId } = params

        try {
          const { getMigramarRows } = await import('server/api/migramar.server')
          const filtered = await getMigramarRows(areaId)
          if (!filtered) {
            return Response.json(
              { success: false, message: 'Data sheet not found' },
              { status: 500 }
            )
          }

          return Response.json(filtered satisfies MigramarApiResponse)
        } catch (error: any) {
          console.error('Migramar API error:', error.message)
          return Response.json(
            { success: false, message: 'Internal server error' } satisfies MigramarApiResponse,
            { status: 500 }
          )
        }
      },
    },
  },
})
