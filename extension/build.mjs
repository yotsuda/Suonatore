// The extension, one bundle (Node, inside VS Code). CommonJS, as VS Code loads an extension; .cjs, since
// the package is "type": "module" for the sources and tests (Node runs the .ts files as they are).
import { build } from 'esbuild';

await build({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['vscode'],
  outfile: 'dist/extension.cjs',
  sourcemap: true,
});
console.log('built dist/extension.cjs');
