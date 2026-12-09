import { defineConfig } from 'tsdown'

/**
 * Host-half build: plain ESM consumed by the Node loader (exports ".").
 *
 * The host half has ZERO runtime @deepseek-ai imports: the type-only
 * imports vanish at compile time, and the credential seam is reached
 * structurally (ctx.get('credentials')). A published copy must never
 * resolve an npm-mirror dsh-tools from the profile's node_modules.
 */
export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: 'esm',
    outDir: 'lib',
    outFile: 'index.js',
    clean: false,
    sourcemap: true,
    external: [/^@deepseek-ai\//, /^schemastery$/],
    unbundle: true,
    target: 'node24',
    outExtensions: () => ({ js: '.js' }),
  }
])
