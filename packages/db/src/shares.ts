import { newId } from "./ids.js";
import type { Db } from "./mail.js";
import type { ShareLineInput } from "./access.js";

export async function insertShareTable(db: Db, businessId: string, shares: ShareLineInput[]) {
  const last = await db.shareTable.findFirst({ where: { businessId }, orderBy: { version: "desc" } });
  return db.shareTable.create({
    data: {
      id: newId(),
      businessId,
      version: (last?.version ?? 0) + 1,
      lines: {
        create: shares.map((share) => ({
          id: newId(),
          membershipId: share.membershipId,
          shareBp: share.shareBp,
        })),
      },
    },
  });
}
