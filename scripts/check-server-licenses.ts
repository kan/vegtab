import fs from 'node:fs';
import path from 'node:path';
import { SERVER_PACKAGES, packageDirOf, withDependencies } from './licenses-plugin.ts';

/**
 * Run after `vite build` (npm run build): every package in the Worker's bundle must be on the licences
 * page, that is in SERVER_PACKAGES with their dependencies. The licences plugin sees only the screen's
 * bundle, and what @cloudflare/vite-plugin adds to the Worker (the nodejs_compat polyfills for a
 * `node:` import) is not in src/worker's imports, so only the output can tell. The Worker's output is
 * dist/<the top-level name of wrangler.jsonc>/, beside the screen's dist/client/
 */
const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const maps = fs.readdirSync(dist)
  .filter(name => name !== 'client')
  .map(name => path.join(dist, name, 'index.js.map'))
  .filter(file => fs.existsSync(file));
// vite build empties only the directories it writes: a Worker's output left by an older build (another
// top-level name) would be a second one, so stop rather than guess
if (maps.length !== 1) {
  throw new Error(`check-server-licenses: expected one dist/<worker>/index.js.map, found ${maps.length}; remove dist and build again`);
}

const listed = withDependencies(SERVER_PACKAGES, root);
const bundled = new Set<string>();
const { sources } = JSON.parse(fs.readFileSync(maps[0], 'utf8')) as { sources: string[] };
for (const source of sources) {
  const dir = packageDirOf(path.resolve(path.dirname(maps[0]), source));
  if (dir) bundled.add(path.resolve(dir));
}
const missing = [...bundled].filter(dir => !listed.has(dir)).map(dir => path.relative(root, dir));
if (missing.length > 0) {
  console.error('check-server-licenses: the Worker bundles packages the licences page does not list; add them to SERVER_PACKAGES in scripts/licenses-plugin.ts');
  for (const dir of missing) console.error(`  ${dir}`);
  process.exit(1);
}
