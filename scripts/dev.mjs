// Starts the kan-game.app ID platform (kan/game's wrangler dev) and the game
// (vite) together (kan/game docs/GAME_GUIDE.md「ローカルの開発」). The screen
// and the Worker (the API and the share pages) are both served by vite through
// @cloudflare/vite-plugin, so there is no /api proxy. The ID platform takes a
// free port, so another project's wrangler dev cannot collide. The Worker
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

/** One variable of a .dev.vars file, unquoted. */
function devVar(file, name) {
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (match?.[1] !== name) continue;
    const value = match[2].trim();
    return /^(['"]).*\1$/.test(value) ? value.slice(1, -1) : value;
  }
  return undefined;
}

// kan/game beside this repository, unless KAN_GAME_DIR says otherwise.
const gameDir = resolve(process.env.KAN_GAME_DIR ?? resolve(root, "../game"));
const gameVars = resolve(gameDir, ".dev.vars");
const publicKeys = existsSync(gameVars)
  ? devVar(gameVars, "ID_PUBLIC_KEYS")
  : undefined;
if (!publicKeys) {
  console.error(
    `kan/game is needed at ${gameDir} with its local key: run \`npm install\`, \`npm run generate-key -- --dev-vars\` and \`npx wrangler d1 migrations apply DB --local\` there (see its README), or set KAN_GAME_DIR.`,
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

// The ID platform takes requests from the screen (through the game's Worker)
// and serves its own portal pages. It listens on 127.0.0.1, where freePorts
// found the port free.
const gameArgs = [
  "dev",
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
  spawn(bin(gameDir, "wrangler"), gameArgs, {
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
      ...registryEnv,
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
