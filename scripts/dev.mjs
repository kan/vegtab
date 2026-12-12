// Starts the kan-game.app ID platform (kan/game's cf dev) and the game (vite)
// together (kan/game docs/GAME_GUIDE.md「ローカルの開発」). The screen and the
// Worker (the API and the share pages) are both served by vite through
// @cloudflare/vite-plugin, so there is no /api proxy. The ID platform takes a
// free port, so another project's dev server cannot collide. The Worker
// reaches it through the dev registry, which links the `ID` service binding to
// the running kan/game Worker. Under `roji run`, vite listens on the port roji
// chose and both Workers accept the URL roji assigned as an origin.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** `count` distinct free ports: all are held until every one is chosen. */
async function freePorts(count) {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise((resolve, reject) => {
          const server = createServer();
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => resolve(server));
        }),
    ),
  );
  const ports = servers.map((server) => String(server.address().port));
  await Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(resolve))),
  );
  return ports;
}

/**
 * The variables of a .dev.vars (or .env) file, unquoted; none if there is no
 * file. As dotenv reads them: an `export ` before the name is allowed, and the
 * last line of a name wins.
 */
function devVars(file) {
  const vars = new Map();
  if (!existsSync(file)) return vars;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!match) continue;
    const value = match[2].trim();
    vars.set(match[1], /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value);
  }
  return vars;
}

// kan/game beside this repository, unless KAN_GAME_DIR says otherwise.
const gameDir = resolve(process.env.KAN_GAME_DIR ?? resolve(root, "../game"));
const publicKeys = devVars(resolve(gameDir, ".dev.vars")).get("ID_PUBLIC_KEYS");
if (!publicKeys) {
  console.error(
    `kan/game is needed at ${gameDir} with its local key: run \`npm install\`, \`npm run generate-key -- --dev-vars\` and \`npm run db:migrate:local\` there (see its README), or set KAN_GAME_DIR.`,
  );
  process.exit(1);
}

// The ID platform's port, and a devtools port for each Worker.
const [gamePort, apiInspector, gameInspector] = await freePorts(3);
const rojiUrl = process.env.ROJI_URL;
const screenPort = (rojiUrl && process.env.PORT) || "5173";
const screenUrl = rojiUrl
  ? new URL(rojiUrl).origin
  : `http://localhost:${screenPort}`;
const screenOrigins = [
  ...new Set([screenUrl, `http://localhost:${screenPort}`]),
].join(",");
const portal = `http://localhost:${gamePort}`;

// npm puts .cmd shims on the PATH on Windows; those need a shell.
const shell = process.platform === "win32";

// One dev registry for both processes: vite-plugin's default
// (~/.config/cloudflare/dev-registry/v5) differs from wrangler dev's, and `ID`
// would then fail with `Worker "kan-game-local" not found`. The path is the
// one kan/game docs/GAME_GUIDE.md「ローカルの開発」 settles on (wrangler's
// default on Linux; elsewhere wrangler's default differs, but both processes
// get this value anyway).
const registryEnv = {
  ...process.env,
  CLOUDFLARE_DEV_REGISTRY_PATH: join(homedir(), ".config", ".wrangler", "registry"),
};
// The game runs the top level (local) of its wrangler.jsonc: CLOUDFLARE_ENV
// left in the shell by a manual deploy would pick the dev or production env,
// and `ID` would then look for kan-game-dev in the registry. kan/game gets
// `--mode local` besides.
delete registryEnv.CLOUDFLARE_ENV;

// The vars the game's Worker gets under vite, as JSON in VEGTAB_DEV_VARS
// (vite.config.ts devVars): it checks the ID cookie with kan/game's local
// public key, and accepts the screen's origin. These override wrangler.jsonc,
// so the Worker needs no .dev.vars.
const apiVars = {
  ID_PUBLIC_KEYS: publicKeys,
  ALLOWED_ORIGINS: screenOrigins,
  FRONTEND_URL: screenUrl,
  // Signs the old vegtab.app accounts' tokens (the handover from the old URL)
  JWT_SECRET: process.env.JWT_SECRET || "local-dev-secret",
  // The key of the daily seeds (src/worker/lib/seed.ts)
  DAILY_SEED_SECRET:
    process.env.DAILY_SEED_SECRET || "local-dev-daily-seed-secret",
};
// Web Push stays off locally unless a key pair is given here
// (scripts/generate-vapid-keys.ts).
for (const name of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"])
  if (process.env[name]) apiVars[name] = process.env[name];
// Under vite, a value in .dev.vars (or, without one, .env and .env.local:
// wrangler's getVarsForDev) beats the one passed here, unlike
// `wrangler dev --var`. It would be used silently: the screen's origin
// refused, or the cookie checked with another key. So stop on any of these
// names in those files, whatever the value. From TAKO-SEN's scripts/dev.mjs.
const clashes = [".dev.vars", ".env", ".env.local"].flatMap((name) => {
  const vars = devVars(resolve(root, name));
  return Object.keys(apiVars)
    .filter((key) => vars.has(key))
    .map((key) => `${key} (${name})`);
});
if (clashes.length > 0) {
  console.error(
    `scripts/dev.mjs passes these itself, but vite would use the value in the file instead: ${clashes.join(", ")}. Remove them from the file.`,
  );
  process.exit(1);
}
// Without .dev.vars vite reads the process environment too: these names come
// through VEGTAB_DEV_VARS alone.
const viteEnv = { ...registryEnv };
for (const name of Object.keys(apiVars)) delete viteEnv[name];

// The ID platform takes requests from the screen (through the game's Worker)
// and serves its own portal pages. It listens on 127.0.0.1, where freePorts
// found the port free. cf passes what follows `--` to wrangler dev.
const gameArgs = [
  "dev",
  "--mode",
  "local",
  "--",
  "--ip",
  "127.0.0.1",
  "--port",
  gamePort,
  "--inspector-port",
  gameInspector,
  "--var",
  `ALLOWED_ORIGINS:${screenOrigins}`,
  "--var",
  `PORTAL_ORIGIN:${portal}`,
];

console.log(`vegtab: ${screenUrl}  (ID platform ${portal})`);

/**
 * A package's own command, run directly (not through npx): stopping the child
 * then stops the server itself, which stops its workerd.
 */
const bin = (dir, name) =>
  resolve(dir, "node_modules/.bin", shell ? `${name}.cmd` : name);

const children = [
  spawn(bin(gameDir, "cf"), gameArgs, {
    cwd: gameDir,
    stdio: ["ignore", "inherit", "inherit"],
    shell,
    env: registryEnv,
  }),
  // Only one process may read the keyboard: two readers would split the key
  // presses, so it is this repository's vite.
  // A moved port would be an origin the Workers reject, so fail instead.
  spawn(bin(root, "vite"), ["--port", screenPort, "--strictPort"], {
    cwd: root,
    stdio: "inherit",
    shell,
    env: {
      ...viteEnv,
      VEGTAB_DEV_VARS: JSON.stringify(apiVars),
      VEGTAB_INSPECTOR_PORT: apiInspector,
      VITE_KAN_GAME_PORTAL: portal,
    },
  }),
];

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  // A server that ignores SIGTERM must not keep its port.
  setTimeout(() => {
    for (const child of children) child.kill("SIGKILL");
  }, 5000).unref();
}

for (const child of children) {
  child.once("error", (error) => {
    console.error(error);
    stop(1);
  });
  // No server alone is a working app.
  child.once("exit", (code) => stop(code ?? 1));
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));
