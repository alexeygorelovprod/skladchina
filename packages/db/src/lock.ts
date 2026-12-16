import type { Prisma } from "@prisma/client";
import { prisma } from "./client.js";

export async function withLock<T>(key: string, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key})::bigint)`;
      return fn(tx);
    },
    { timeout: 20_000 },
  );
}
