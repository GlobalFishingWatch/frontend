import { createFileRoute } from '@tanstack/react-router'

import type { MigramarApiResponse } from 'features/migramar/migramar.types'

export const Route = createFileRoute('/api/migramar/')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { isSameOrigin, forbiddenResponse } = await import('server/api/utils/request')
        // Only the platform frontend reads these routes
        if (!isSameOrigin(request)) {
          return forbiddenResponse()
        }
        try {
          const { getMigramarRows } = await import('server/api/migramar.server')
          const rows = await getMigramarRows()
          if (!rows) {
            return Response.json(
              { success: false, message: 'Data sheet not found' } satisfies MigramarApiResponse,
              { status: 500 }
            )
          }
          return Response.json(rows satisfies MigramarApiResponse)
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
