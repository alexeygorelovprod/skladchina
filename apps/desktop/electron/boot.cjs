const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const ports = require("./ports.cjs");
const { startMiniRedis } = require("./mini-redis.cjs");

const here = __dirname;
const appRoot = path.join(here, "..");
const packaged = fs.existsSync(path.join(appRoot, "server", "api.mjs"));
const repoRoot = packaged ? appRoot : path.join(here, "..", "..", "..");

function logLine(logFile, text) {
  const line = `[${new Date().toISOString()}] ${text}`;
  fs.appendFileSync(logFile, `${line}\n`);
  console.log(line);
}

function splitSql(sql) {
  const statements = [];
  let current = "";
  let quote = false;
  let dollar = null;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    if (dollar) {
      if (sql.startsWith(dollar, index)) {
        current += dollar;
        index += dollar.length - 1;
        dollar = null;
      } else current += char;
      continue;
    }
    if (quote) {
      current += char;
      if (char === "'" && sql[index + 1] === "'") current += sql[++index];
      else if (char === "'") quote = false;
      continue;
    }
    if (char === "'") {
      quote = true;
      current += char;
      continue;
    }
    if (char === "$") {
      const marker = sql.slice(index).match(/^\$[A-Za-z0-9_]*\$/);
      if (marker) {
        dollar = marker[0];
        current += dollar;
        index += dollar.length - 1;
        continue;
      }
    }
    if (char === ";") {
      const statement = current.trim();
      if (statement) statements.push(statement);
      current = "";
      continue;
    }
    current += char;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function base32(size) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  return [...crypto.randomBytes(size)].map((byte) => alphabet[byte % 32]).join("");
}

function loadSecrets(dataDir) {
  const file = path.join(dataDir, "secrets.json");
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  const secrets = {
    postgresPassword: crypto.randomBytes(18).toString("base64url"),
    jwtSecret: crypto.randomBytes(32).toString("base64url"),
    adminJwtSecret: crypto.randomBytes(32).toString("base64url"),
    codePepper: crypto.randomBytes(32).toString("base64url"),
    s3AccessKey: crypto.randomBytes(12).toString("base64url"),
    s3SecretKey: crypto.randomBytes(24).toString("base64url"),
    adminPassword: crypto.randomBytes(12).toString("base64url"),
    adminTotpSecret: base32(32),
  };
  fs.writeFileSync(file, `${JSON.stringify(secrets)}\n`, { mode: 0o600 });
  return secrets;
}

function runtimeEnv(secrets) {
  return {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    NODE_ENV: "production",
    HOST: "127.0.0.1",
    PORT: String(ports.api),
    DATABASE_URL: `postgresql://skladchina:${encodeURIComponent(secrets.postgresPassword)}@127.0.0.1:${ports.postgres}/skladchina?schema=public`,
    REDIS_URL: `redis://127.0.0.1:${ports.redis}`,
    S3_ENDPOINT: `http://127.0.0.1:${ports.s3}`,
    S3_REGION: "us-east-1",
    S3_BUCKET: "skladchina",
    S3_ACCESS_KEY: secrets.s3AccessKey,
    S3_SECRET_KEY: secrets.s3SecretKey,
    JWT_SECRET: secrets.jwtSecret,
    ADMIN_JWT_SECRET: secrets.adminJwtSecret,
    CODE_PEPPER: secrets.codePepper,
    ADMIN_PASSWORD: secrets.adminPassword,
    ADMIN_TOTP_SECRET: secrets.adminTotpSecret,
    DEV_EXPOSE_CODES: "true",
    ALLOW_EARLY_PERIOD_CLOSE: "true",
    APP_ORIGINS: `http://127.0.0.1:${ports.ui},http://localhost:${ports.ui}`,
    ADMIN_ORIGINS: `http://127.0.0.1:${ports.admin},http://localhost:${ports.admin}`,
    ADMIN_EMAILS: "admin@skladchina.local",
  };
}

function serveUi(rootDir, port, apiUrl) {
  const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".json": "application/json",
    ".woff2": "font/woff2",
  };
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://127.0.0.1").pathname);
    let file = path.normalize(path.join(rootDir, pathname));
    if (!file.startsWith(rootDir)) {
      response.writeHead(403);
      response.end();
      return;
    }
    if (pathname === "/" || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(rootDir, "index.html");
    }
    if (!fs.existsSync(file)) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    let body = fs.readFileSync(file);
    if (file.endsWith(`${path.sep}index.html`) || file.endsWith("index.html")) {
      const snippet = `<head><script>window.SKLADCHINA_API=${JSON.stringify(apiUrl)}</script>`;
      body = Buffer.from(body.toString("utf8").replace("<head>", snippet));
    }
    response.writeHead(200, {
      "content-type": types[path.extname(file)] || "application/octet-stream",
      "cache-control": "no-cache",
    });
    response.end(body);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function waitForHealth(logFile) {
  const url = `http://127.0.0.1:${ports.api}/health`;
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = () => {
      const request = http.get(url, (response) => {
        response.resume();
        if (response.statusCode === 200) resolve();
        else retry();
      });
      request.on("error", retry);
    };
    const retry = () => {
      if (Date.now() - started > 120_000) {
        reject(new Error(`Сервер не ответил. Подробности: ${logFile}`));
        return;
      }
      setTimeout(tick, 500);
    };
    tick();
  });
}

async function prepareDatabase(pg, Client, logFile) {
  const dataDir = pg.options.databaseDir;
  if (!fs.existsSync(path.join(dataDir, "PG_VERSION"))) {
    logLine(logFile, "создаю базу PostgreSQL");
    await pg.initialise();
  }
  logLine(logFile, "запускаю PostgreSQL");
  await pg.start();
  try {
    await pg.createDatabase("skladchina");
    logLine(logFile, "база skladchina создана");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already exists|уже существует/i.test(message)) throw error;
  }

  const client = new Client({ connectionString: runtimeEnv().DATABASE_URL });
  await client.connect();
  const existing = await client.query("SELECT to_regclass('public.users') AS name");
  if (!existing.rows[0]?.name) {
    logLine(logFile, "создаю таблицы");
    const schemaPath = packaged
      ? path.join(appRoot, "server", "schema.sql")
      : path.join(here, "schema.sql");
    const triggerPath = packaged
      ? path.join(appRoot, "server", "append-only.sql")
      : path.join(repoRoot, "packages", "db", "sql", "append-only.sql");
    for (const statement of splitSql(fs.readFileSync(schemaPath, "utf8"))) {
      await client.query(statement);
    }
    for (const statement of splitSql(fs.readFileSync(triggerPath, "utf8"))) {
      await client.query(statement);
    }
  }
  await client.end();
}

function pipe(child, logFile, name) {
  const write = (chunk) => logLine(logFile, `${name}: ${chunk.toString().trim()}`);
  child.stdout?.on("data", write);
  child.stderr?.on("data", write);
  child.on("exit", (code) => {
    if (code) logLine(logFile, `${name} завершился с кодом ${code}`);
  });
}

async function startServices(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const secrets = loadSecrets(dataDir);
  const logFile = path.join(dataDir, "boot.log");
  logLine(logFile, "запуск Складчины");

  const redis = await startMiniRedis(ports.redis);
  logLine(logFile, `redis ${ports.redis}`);

  const S3rver = require("s3rver");
  const s3Dir = path.join(dataDir, "s3");
  fs.mkdirSync(s3Dir, { recursive: true });
  const s3 = await new S3rver({
    port: ports.s3,
    address: "127.0.0.1",
    directory: s3Dir,
    silent: true,
    configureBuckets: [{ name: "skladchina" }],
  }).run();
  logLine(logFile, `файлы ${ports.s3}`);

  // Каталог /opt принадлежит root. Бинарники уже исполняемые, повторный chmod не обязателен.
  const fsPromises = require("node:fs/promises");
  const chmodFile = fsPromises.chmod.bind(fsPromises);
  fsPromises.chmod = async (target, mode) => {
    try {
      await chmodFile(target, mode);
    } catch (error) {
      if (!error || error.code !== "EPERM") throw error;
    }
  };

  const imported = await import("embedded-postgres");
  const EmbeddedPostgres = imported.default;
  const pg = new EmbeddedPostgres({
    databaseDir: path.join(dataDir, "pg"),
    user: "skladchina",
    password: secrets.postgresPassword,
    port: ports.postgres,
    persistent: true,
    authMethod: "password",
    onLog: (message) => logLine(logFile, `postgres: ${String(message).trim()}`),
    onError: (message) => logLine(logFile, `postgres error: ${message instanceof Error ? message.message : String(message)}`),
  });
  const { Client } = require("pg");
  await prepareDatabase(pg, Client, logFile);

  const env = runtimeEnv(secrets);
  const node = process.env.SKLADCHINA_NODE || process.execPath;
  const children = [];
  const launch = (label, args) => {
    const child = spawn(node, args, { env, cwd: appRoot, stdio: ["ignore", "pipe", "pipe"] });
    pipe(child, logFile, label);
    return child;
  };
  const runOnce = async (label, args) => {
    const code = await new Promise((resolve) => launch(label, args).on("exit", resolve));
    if (code !== 0) throw new Error(`${label} завершился с кодом ${code}. Журнал: ${logFile}`);
  };
  if (packaged) await runOnce("seed", [path.join(appRoot, "server", "seed.mjs")]);
  else {
    await runOnce("seed", [
      path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs"),
      path.join(repoRoot, "packages", "db", "src", "seed.ts"),
    ]);
  }
  if (packaged) {
    children.push(launch("api", [path.join(appRoot, "server", "api.mjs")]));
    children.push(launch("worker", [path.join(appRoot, "server", "worker.mjs")]));
  } else {
    const tsx = path.join(repoRoot, "node_modules", "tsx", "dist", "cli.mjs");
    children.push(launch("api", [tsx, path.join(repoRoot, "apps", "api", "src", "index.ts")]));
    children.push(launch("worker", [tsx, path.join(repoRoot, "apps", "worker", "src", "index.ts")]));
  }

  const uiRoot = packaged ? path.join(appRoot, "ui", "desktop") : path.join(repoRoot, "apps", "desktop", "dist");
  const adminRoot = packaged ? path.join(appRoot, "ui", "admin") : path.join(repoRoot, "apps", "admin", "dist");
  const apiUrl = `http://127.0.0.1:${ports.api}`;
  const ui = await serveUi(uiRoot, ports.ui, apiUrl);
  const admin = await serveUi(adminRoot, ports.admin, apiUrl);
  await waitForHealth(logFile);
  logLine(logFile, "сервер готов");

  return {
    logFile,
    uiUrl: `http://127.0.0.1:${ports.ui}/`,
    adminUrl: `http://127.0.0.1:${ports.admin}/`,
    async stop() {
      for (const child of children) child.kill();
      ui.close();
      admin.close();
      redis.close();
      await new Promise((resolve) => s3.close(resolve));
      try {
        await pg.stop();
      } catch {
        /* база уже остановлена */
      }
    },
  };
}

module.exports = { startServices, ports };

if (require.main === module) {
  const dataDir = process.env.SKLADCHINA_DATA || path.join(process.env.HOME || ".", ".skladchina");
  startServices(dataDir).catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
