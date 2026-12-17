import { createFileRoute } from '@tanstack/react-router'

import type { MigramarApiResponse } from 'features/migramar/migramar.types'

export const Route = createFileRoute('/api/migramar/')({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        const { isSameOrigin, forbiddenResponse } = await import('server/api/utils/request')
        // Only the platform frontend reads this route
        if (!isSameOrigin(request)) {
          return forbiddenResponse()
        }
        try {
          const { getMigramarData } = await import('server/api/migramar.server')
          const data = await getMigramarData()
          if (!data) {
            return Response.json(
              {
                success: false,
                message: 'Required sheets not found',
              } satisfies MigramarApiResponse,
              { status: 500 }
            )
          }
          return Response.json(data satisfies MigramarApiResponse)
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
