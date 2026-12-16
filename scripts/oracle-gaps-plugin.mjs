// Nx plugin: adds an `oracle-gaps` target to every lib that has an oracle file
// (`libs/<lib>/src/**/*.oracle.test.ts`). The target runs scripts/oracle-gaps.sh, which reads the
// owned source files from the oracles' `owns:` entries, so a new oracle needs no config.

const ORACLE_GAPS_TARGET = {
  executor: 'nx:run-commands',
  cache: true,
  // The union of what the libs' `test` targets need before vitest can run.
  dependsOn: ['^build', 'proto:generate', '^proto:generate'],
  inputs: [
    'default',
    '^default',
    '{workspaceRoot}/scripts/oracle-gaps.sh',
    { externalDependencies: ['@tanstack/oracles', 'vitest'] },
  ],
  options: { command: 'scripts/oracle-gaps.sh {projectRoot}' },
}

export const createNodes = [
  'libs/*/src/**/*.oracle.test.ts',
  (oracleFiles) =>
    oracleFiles.map((file) => {
      const projectRoot = file.split('/').slice(0, 2).join('/')
      return [
        file,
        { projects: { [projectRoot]: { targets: { 'oracle-gaps': ORACLE_GAPS_TARGET } } } },
      ]
    }),
]

export const createNodesV2 = createNodes
