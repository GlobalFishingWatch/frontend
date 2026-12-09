import { createFileRoute } from '@tanstack/react-router'
import { lowerCase } from 'es-toolkit'

import { DEFAULT_WORKSPACE_ID } from '@platform/config/map/workspaces'

import { preloadDefaultWorkspaceDataviews } from 'features/_map/workspace/default-workspace-preload.loaders'
import Workspace from 'features/_map/workspace/Workspace'
import { getRouteHead } from 'router/router.meta'

export const Route = createFileRoute('/_platform/_map/map/$category/$workspaceId/')({
  component: Workspace,
  // Any other workspace has its own dataviews, so only the default one is preloaded
  loader: ({ context, params }) =>
    params.workspaceId === DEFAULT_WORKSPACE_ID
      ? preloadDefaultWorkspaceDataviews(context)
      : undefined,
  head: ({ params }) =>
    getRouteHead({
      category: lowerCase(params.category || ''),
    }),
})
