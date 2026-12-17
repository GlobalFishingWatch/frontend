import { createFileRoute } from '@tanstack/react-router'

import type { MigramarOptionsApiResponse } from 'features/migramar/migramar.types'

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
