// Bundles the server and its scripts. Workspace source is bundled in; npm packages stay external.
import { resolve } from 'node:path';
import { build } from 'esbuild';

await build({
  entryPoints: {
    index: 'src/index.ts',
    migrate: 'src/scripts/migrate.ts',
    seed: 'src/scripts/seed.ts',
    invite: 'src/scripts/invite.ts',
  },
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  packages: 'external',
  // The shared workspace package is TypeScript source, so it is compiled in.
  alias: { '@dota-bingo/shared': resolve(import.meta.dirname, '../../packages/shared/src/index.ts') },
  sourcemap: true,
  logLevel: 'info',
});
