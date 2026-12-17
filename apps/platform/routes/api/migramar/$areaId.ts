import { createFileRoute } from '@tanstack/react-router'

import type { MigramarApiResponse } from 'features/migramar/migramar.types'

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
