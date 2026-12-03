import { build } from 'esbuild';

await build({
  entryPoints: ['src/handler.ts'],
  outfile: 'dist/index.mjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // O AWS SDK v3 já vem no runtime Node.js 22 da Lambda.
  external: ['@aws-sdk/*'],
});
