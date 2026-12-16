import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import S3rver from "s3rver";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function loadEnvFile(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Задайте ${name} в .env`);
  return value;
}

loadEnvFile(path.join(root, ".env"));

const dataRoot = path.join(process.env.LOCALAPPDATA ?? process.cwd(), "skladchina-data");
const redisExe = path.join(
  process.env.LOCALAPPDATA ?? "",
  "skladchina-tools",
  "redis",
  "redis-server.exe",
);

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    const done = (open) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(400);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

const children = [];

function keep(child) {
  children.push(child);
  child.stdout?.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
}

async function postgres() {
  if (await portOpen(5432)) {
    console.log("[infra] postgres already listening on 5432");
    return;
  }
  const databaseDir = path.join(dataRoot, "pg");
  mkdirSync(databaseDir, { recursive: true });
  const db = new EmbeddedPostgres({
    databaseDir,
    user: required("POSTGRES_USER"),
    password: required("POSTGRES_PASSWORD"),
    port: 5432,
    persistent: true,
    onLog: () => {},
    onError: (error) => console.error("[infra][pg]", error),
  });
  try {
    await db.initialise();
    console.log("[infra] postgres cluster created");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already|exists|initdb/i.test(message)) throw error;
    console.log("[infra] postgres cluster already initialised");
  }
  await db.start();
  try {
    await db.createDatabase(required("POSTGRES_DB"));
    console.log("[infra] database skladchina created");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/already exists/i.test(message)) throw error;
    console.log("[infra] database skladchina already exists");
  }
  console.log("[infra] postgres ready on 5432");
}

async function redis() {
  if (await portOpen(6379)) {
    console.log("[infra] redis already listening on 6379");
    return;
  }
  const child = spawn(
    redisExe,
    ["--bind", "127.0.0.1", "--port", "6379", "--save", "", "--appendonly", "no"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  keep(child);
  console.log("[infra] redis starting");
}

async function s3() {
  if (await portOpen(4568)) {
    console.log("[infra] s3 already listening on 4568");
    return;
  }
  const directory = path.join(dataRoot, "s3");
  mkdirSync(directory, { recursive: true });
  const server = new S3rver({
    port: 4568,
    address: "127.0.0.1",
    directory,
    silent: true,
    configureBuckets: [{ name: "skladchina" }],
  });
  await server.run();
  console.log("[infra] s3 ready on 4568");
}

await postgres();
await redis();
await s3();
console.log("[infra] ready");

process.on("SIGINT", () => {
  for (const child of children) child.kill();
  process.exit(0);
});
setInterval(() => {}, 60_000);
