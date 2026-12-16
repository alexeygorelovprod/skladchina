import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { Client } from "pg";

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env") });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is missing");

const sql = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../sql/append-only.sql"), "utf8");
const client = new Client({ connectionString: databaseUrl });
await client.connect();
await client.query(sql);
await client.end();
console.log("[skladchina] append-only triggers are in place");
