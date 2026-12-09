import { createFileRoute } from '@tanstack/react-router'

import { preloadDefaultWorkspaceDataviews } from 'features/_map/workspace/default-workspace-preload.loaders'
import Workspace from 'features/_map/workspace/Workspace'
import { getRouteHead } from 'router/router.meta'

export const Route = createFileRoute('/_platform/_map/map/')({
  component: Workspace,
  loader: ({ context }) => preloadDefaultWorkspaceDataviews(context),
  head: () => getRouteHead(),
})
