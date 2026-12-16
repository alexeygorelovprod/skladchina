import bcrypt from "bcryptjs";
import { dateToUtc, endOfPeriod, utcToday } from "@skladchina/domain";
import { prisma } from "./client.js";

const DEMO = "00000000-0000-4000-8000-000000000001";
const ANNA = "00000000-0000-4000-8000-0000000000a1";
const BORIS = "00000000-0000-4000-8000-0000000000b1";
const ANNA_MEMBER = "00000000-0000-4000-8000-0000000000a2";
const BORIS_MEMBER = "00000000-0000-4000-8000-0000000000b2";
const ADMIN = "00000000-0000-4000-8000-0000000000ad";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Задайте ${name} в .env`);
  return value;
}

async function main() {
  const password = requiredEnv("ADMIN_PASSWORD");
  const totpSecret = requiredEnv("ADMIN_TOTP_SECRET");
  const passwordHash = await bcrypt.hash(password, 10);
  await prisma.adminUser.upsert({
    where: { email: "admin@skladchina.local" },
    update: { passwordHash, totpSecret },
    create: { id: ADMIN, email: "admin@skladchina.local", passwordHash, totpSecret },
  });
  await prisma.serviceSetting.upsert({
    where: { key: "service" },
    update: {},
    create: { key: "service", value: { supportEmail: "admin@skladchina.local", maintenanceMode: false } },
  });

  const demo = await prisma.business.findUnique({ where: { id: DEMO } });
  if (!demo) {
    const startsOn = `${utcToday().slice(0, 8)}01`;
    const endsOn = endOfPeriod(startsOn, "month");
    await prisma.user.upsert({
      where: { email: "anna@demo.skladchina.local" },
      update: { displayName: "Анна Крылова" },
      create: { id: ANNA, email: "anna@demo.skladchina.local", displayName: "Анна Крылова", locale: "ru" },
    });
    await prisma.user.upsert({
      where: { email: "boris@demo.skladchina.local" },
      update: { displayName: "Борис Левин" },
      create: { id: BORIS, email: "boris@demo.skladchina.local", displayName: "Борис Левин", locale: "ru" },
    });
    await prisma.business.create({
      data: {
        id: DEMO,
        name: "Пекарня «Два подоконника»",
        currency: "RUB",
        shareMode: "by_contribution",
        reserveRateBp: 1000,
        spendLimitMinor: 500000n,
        periodKind: "month",
        status: "active",
        founderUserId: ANNA,
        isDemo: true,
        periodStartsOn: dateToUtc(startsOn),
        periodEndsOn: dateToUtc(endsOn),
        launchedAt: new Date(),
      },
    });
    await prisma.membership.createMany({
      data: [
        { id: ANNA_MEMBER, businessId: DEMO, userId: ANNA, role: "founder", status: "active", shareBp: 6000 },
        { id: BORIS_MEMBER, businessId: DEMO, userId: BORIS, role: "partner", status: "active", shareBp: 4000 },
      ],
    });
    const tableId = "00000000-0000-4000-8000-0000000000c1";
    await prisma.shareTable.create({
      data: {
        id: tableId,
        businessId: DEMO,
        version: 1,
        lines: {
          create: [
            { id: "00000000-0000-4000-8000-0000000000c2", membershipId: ANNA_MEMBER, shareBp: 6000 },
            { id: "00000000-0000-4000-8000-0000000000c3", membershipId: BORIS_MEMBER, shareBp: 4000 },
          ],
        },
        acceptances: {
          create: [
            { id: "00000000-0000-4000-8000-0000000000c4", membershipId: ANNA_MEMBER },
            { id: "00000000-0000-4000-8000-0000000000c5", membershipId: BORIS_MEMBER },
          ],
        },
      },
    });
    await prisma.contribution.createMany({
      data: [
        {
          id: "00000000-0000-4000-8000-0000000000d1",
          businessId: DEMO,
          membershipId: ANNA_MEMBER,
          kind: "money",
          amountMinor: 15000000n,
          description: "Деньги на запуск",
          confirmedAt: new Date(),
        },
        {
          id: "00000000-0000-4000-8000-0000000000d2",
          businessId: DEMO,
          membershipId: BORIS_MEMBER,
          kind: "property",
          amountMinor: 10000000n,
          description: "Печь и витрина",
          confirmedAt: new Date(),
        },
      ],
    });
    await prisma.ledgerEntry.createMany({
      data: [
        {
          id: "00000000-0000-4000-8000-0000000000e1",
          businessId: DEMO,
          type: "income",
          amountMinor: 8000000n,
          occurredOn: dateToUtc(startsOn),
          category: "продажи",
          comment: "Первая неделя",
          authorId: ANNA,
        },
        {
          id: "00000000-0000-4000-8000-0000000000e2",
          businessId: DEMO,
          type: "expense",
          amountMinor: 1200000n,
          occurredOn: dateToUtc(startsOn),
          category: "закупка",
          comment: "Мука и масло",
          authorId: BORIS,
        },
        {
          id: "00000000-0000-4000-8000-0000000000e3",
          businessId: DEMO,
          type: "expense",
          amountMinor: 2000000n,
          occurredOn: dateToUtc(startsOn),
          category: "аренда",
          comment: "Кухня на месяц",
          authorId: ANNA,
        },
      ],
    });
    await prisma.task.create({
      data: {
        id: "00000000-0000-4000-8000-0000000000f1",
        businessId: DEMO,
        title: "Испечь тираж к субботе",
        description: "Двадцать штолленов для предзаказа",
        assigneeId: BORIS_MEMBER,
        status: "in_progress",
        costMinor: 1500000n,
        createdBy: ANNA,
      },
    });
    await prisma.chatMessage.createMany({
      data: [
        { id: "00000000-0000-4000-8000-0000000000f2", businessId: DEMO, authorId: ANNA, body: "Аренду отметила в кассе." },
        { id: "00000000-0000-4000-8000-0000000000f3", businessId: DEMO, authorId: BORIS, body: "Муку тоже внёс, чек в папке." },
      ],
    });
    await prisma.auditEvent.createMany({
      data: [
        { id: "00000000-0000-4000-8000-0000000000f4", businessId: DEMO, actorType: "user", actorId: ANNA, action: "business.created", payload: {} },
        { id: "00000000-0000-4000-8000-0000000000f5", businessId: DEMO, actorType: "user", actorId: ANNA, action: "business.launched", payload: {} },
      ],
    });
  }
  console.log("seed ready");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
