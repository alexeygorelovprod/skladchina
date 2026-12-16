import Redis from "ioredis";
import { calculateDuePeriods } from "@skladchina/db";

const redis = new Redis(process.env.REDIS_URL ?? "redis://127.0.0.1:6379", { maxRetriesPerRequest: 2 });

async function tick(): Promise<void> {
  try {
    await calculateDuePeriods();
    await redis.set("skladchina:worker:heartbeat", new Date().toISOString(), "EX", 90);
  } catch (error) {
    console.error("[skladchina][worker]", error instanceof Error ? error.message : error);
  }
}

async function main(): Promise<void> {
  console.log("[skladchina][worker] started");
  await tick();
  setInterval(() => {
    void tick();
  }, 30_000);
}

void main();
