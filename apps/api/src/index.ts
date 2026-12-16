import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import Redis from "ioredis";
import { z } from "zod";
import { parseMoneyToMinor, type VoteSubject } from "@skladchina/domain";
import {
  AppError,
  acceptFounderTransfer,
  acceptInvitation,
  acceptShares,
  addContribution,
  addLedgerEntry,
  adminReadAudit,
  adminReadChat,
  calculatePeriodForMember,
  castBallot,
  confirmContribution,
  confirmExitReceived,
  confirmPayoutReceived,
  confirmPeriod,
  createBusiness,
  createInvitation,
  createTask,
  createVote,
  currentAdminCode,
  deleteAccount,
  fileComplaint,
  getBusinessView,
  getDemoView,
  getSettings,
  getStoredFile,
  launchBusiness,
  listAdminBusinesses,
  listBusinesses,
  listComplaints,
  listNotifications,
  listUsers,
  markAllNotificationsRead,
  markExitPaid,
  markNotificationRead,
  markPayoutPaid,
  postMessage,
  previewInvitation,
  prisma,
  proposeFounderTransfer,
  proposeTaskContribution,
  publicSettings,
  recalculateShares,
  recordFile,
  requestEmailCode,
  resolveComplaint,
  setBusinessFrozen,
  setFixedShares,
  setUserBlocked,
  updateDraft,
  updateProfile,
  updateSettings,
  updateTaskStatus,
  verifyAdmin,
  verifyEmailCode,
} from "@skladchina/db";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Задайте ${name} в .env`);
  return value;
}

const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? "127.0.0.1",
  jwtSecret: requiredEnv("JWT_SECRET"),
  adminJwtSecret: requiredEnv("ADMIN_JWT_SECRET"),
  pepper: requiredEnv("CODE_PEPPER"),
  devExposeCodes: process.env.DEV_EXPOSE_CODES === "true",
  allowEarlyPeriodClose: process.env.ALLOW_EARLY_PERIOD_CLOSE !== "false",
  adminOrigins: (process.env.ADMIN_ORIGINS ?? "http://127.0.0.1:5174,http://localhost:5174").split(","),
  adminEmails: (process.env.ADMIN_EMAILS ?? "admin@skladchina.local").split(",").map((item) => item.trim().toLowerCase()),
  appOrigins: (process.env.APP_ORIGINS ?? "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5174,http://localhost:5174").split(","),
  redisUrl: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  s3: {
    endpoint: process.env.S3_ENDPOINT ?? "http://127.0.0.1:4568",
    bucket: process.env.S3_BUCKET ?? "skladchina",
    accessKey: requiredEnv("S3_ACCESS_KEY"),
    secretKey: requiredEnv("S3_SECRET_KEY"),
    region: process.env.S3_REGION ?? "us-east-1",
  },
};

const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });
const s3 = new S3Client({
  region: config.s3.region,
  endpoint: config.s3.endpoint,
  forcePathStyle: true,
  credentials: { accessKeyId: config.s3.accessKey, secretAccessKey: config.s3.secretKey },
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

function b64url(value: Buffer | string): string {
  const buffer = typeof value === "string" ? Buffer.from(value) : value;
  return buffer.toString("base64url");
}

function signJwt(payload: Record<string, unknown>, secret: string, ttlSec: number): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec }));
  const data = `${header}.${body}`;
  const signature = b64url(createHmac("sha256", secret).update(data).digest());
  return `${data}.${signature}`;
}

function verifyJwt(token: string, secret: string): { sub: string; aud: string } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new AppError(401, "UNAUTHORIZED");
  const expected = b64url(createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest());
  const left = Buffer.from(parts[2]);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) throw new AppError(401, "UNAUTHORIZED");
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString()) as { sub?: string; aud?: string; exp?: number };
  if (!payload.sub || !payload.aud || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
    throw new AppError(401, "UNAUTHORIZED");
  }
  return { sub: payload.sub, aud: payload.aud };
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function bearer(request: FastifyRequest, secret: string, aud: string): string {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw new AppError(401, "UNAUTHORIZED");
  const payload = verifyJwt(header.slice(7), secret);
  if (payload.aud !== aud) throw new AppError(401, "UNAUTHORIZED");
  return payload.sub;
}

const userIdOf = (request: FastifyRequest) => bearer(request, config.jwtSecret, "user");
const adminIdOf = (request: FastifyRequest) => bearer(request, config.adminJwtSecret, "admin");

function assertAdminOrigin(request: FastifyRequest): void {
  const origin = request.headers.origin;
  if (!origin || !config.adminOrigins.includes(origin)) throw new AppError(403, "ADMIN_ORIGIN");
}

async function issueUser(userId: string) {
  const refreshToken = randomBytes(32).toString("base64url");
  await prisma.refreshToken.create({
    data: {
      id: crypto.randomUUID(),
      userId,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    },
  });
  return { accessToken: signJwt({ sub: userId, aud: "user" }, config.jwtSecret, 15 * 60), refreshToken };
}

async function issueAdmin(adminId: string) {
  const refreshToken = randomBytes(32).toString("base64url");
  await prisma.adminRefreshToken.create({
    data: {
      id: crypto.randomUUID(),
      adminId,
      tokenHash: sha256(refreshToken),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000),
    },
  });
  return { accessToken: signJwt({ sub: adminId, aud: "admin" }, config.adminJwtSecret, 15 * 60), refreshToken };
}

function moneyOf(value: string): bigint {
  try {
    return parseMoneyToMinor(value);
  } catch {
    throw new AppError(400, "BAD_MONEY");
  }
}

function toJsonSafe(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) output[key] = toJsonSafe(item);
    return output;
  }
  return value;
}

async function allowCode(email: string): Promise<boolean> {
  try {
    const key = `skladchina:code:${email}`;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 3600);
    return count <= 8;
  } catch {
    throw new AppError(503, "REDIS_UNAVAILABLE");
  }
}

const app = Fastify({ logger: true });
await app.register(cors, { origin: config.appOrigins });
await app.register(multipart, { limits: { fileSize: 5 * 1024 * 1024 } });
app.addHook("preSerialization", async (_request, _reply, payload) => {
  if (Buffer.isBuffer(payload)) return payload;
  return toJsonSafe(payload);
});
app.setErrorHandler((error, _request, reply) => {
  if (error instanceof AppError) {
    return reply.status(error.status).send({ error: { code: error.code } });
  }
  if (error instanceof z.ZodError) return reply.status(400).send({ error: { code: "VALIDATION" } });
  app.log.error(error);
  return reply.status(500).send({ error: { code: "INTERNAL" } });
});

app.get("/health", async () => {
  await prisma.$queryRaw`SELECT 1`;
  let redisOk = false;
  try {
    redisOk = (await redis.ping()) === "PONG";
  } catch {
    redisOk = false;
  }
  let storage = "down";
  try {
    await s3.send(new HeadBucketCommand({ Bucket: config.s3.bucket }));
    storage = "ok";
  } catch {
    storage = "down";
  }
  return { ok: true, redis: redisOk, storage };
});

app.get("/meta", async () => {
  const settings = await publicSettings();
  return {
    service: "skladchina",
    devExposeCodes: config.devExposeCodes,
    allowEarlyPeriodClose: config.allowEarlyPeriodClose,
    ...settings,
  };
});

app.get("/demo", async () => getDemoView());

app.post("/auth/email/request", async (request) => {
  const body = z.object({ email: z.string().email() }).parse(request.body);
  return requestEmailCode({ email: body.email, pepper: config.pepper, allow: () => allowCode(body.email.toLowerCase()), expose: config.devExposeCodes });
});

app.post("/auth/email/verify", async (request) => {
  const body = z.object({ email: z.string().email(), code: z.string().length(6), displayName: z.string().optional() }).parse(request.body);
  const user = await verifyEmailCode({ ...body, pepper: config.pepper });
  return issueUser(user.id);
});

app.post("/auth/refresh", async (request) => {
  const body = z.object({ refreshToken: z.string() }).parse(request.body);
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(body.refreshToken) } });
  if (!row || row.expiresAt.getTime() < Date.now()) throw new AppError(401, "UNAUTHORIZED");
  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  if (!user || user.status !== "active") throw new AppError(403, "USER_BLOCKED");
  await prisma.refreshToken.delete({ where: { id: row.id } });
  return issueUser(user.id);
});

app.post("/auth/logout", async (request) => {
  const body = z.object({ refreshToken: z.string() }).parse(request.body);
  await prisma.refreshToken.deleteMany({ where: { tokenHash: sha256(body.refreshToken) } });
  return { ok: true };
});

app.post("/auth/apple", async () => {
  throw new AppError(501, "AUTH_PROVIDER_UNAVAILABLE");
});
app.post("/auth/google", async () => {
  throw new AppError(501, "AUTH_PROVIDER_UNAVAILABLE");
});

app.get("/me", async (request) => {
  const userId = userIdOf(request);
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.status !== "active") throw new AppError(401, "UNAUTHORIZED");
  return { id: user.id, email: user.email, displayName: user.displayName, phone: user.phone, locale: user.locale };
});

app.patch("/me", async (request) => {
  const body = z.object({
    displayName: z.string().optional(),
    phone: z.string().nullable().optional(),
    locale: z.enum(["ru", "en"]).optional(),
  }).parse(request.body);
  return updateProfile(userIdOf(request), body);
});

app.delete("/me", async (request) => {
  await deleteAccount(userIdOf(request));
  return { ok: true };
});

app.get("/notifications", async (request) => listNotifications(userIdOf(request)));
app.post("/notifications/read-all", async (request) => {
  await markAllNotificationsRead(userIdOf(request));
  return { ok: true };
});
app.post("/notifications/:id/read", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await markNotificationRead(userIdOf(request), params.id);
  return { ok: true };
});

app.get("/businesses", async (request) => listBusinesses(userIdOf(request)));
app.post("/businesses", async (request) => {
  const body = z.object({
    name: z.string().min(2).max(80),
    currency: z.string().regex(/^[A-Z]{3}$/),
    shareMode: z.enum(["fixed", "by_contribution"]),
    reservePercent: z.number().int().min(0).max(100),
    spendLimit: z.string(),
    periodKind: z.enum(["month", "quarter"]),
  }).parse(request.body);
  const id = await createBusiness(userIdOf(request), {
    name: body.name.trim(),
    currency: body.currency,
    shareMode: body.shareMode,
    reserveRateBp: body.reservePercent * 100,
    spendLimitMinor: moneyOf(body.spendLimit),
    periodKind: body.periodKind,
  });
  return { id };
});

app.get("/businesses/:id", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  return getBusinessView(userIdOf(request), params.id);
});

app.patch("/businesses/:id", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({
    name: z.string().min(2).max(80).optional(),
    reservePercent: z.number().int().min(0).max(100).optional(),
    spendLimit: z.string().optional(),
    periodKind: z.enum(["month", "quarter"]).optional(),
  }).parse(request.body);
  await updateDraft(userIdOf(request), params.id, {
    name: body.name,
    reserveRateBp: body.reservePercent === undefined ? undefined : body.reservePercent * 100,
    spendLimitMinor: body.spendLimit === undefined ? undefined : moneyOf(body.spendLimit),
    periodKind: body.periodKind,
  });
  return { ok: true };
});

app.post("/businesses/:id/invitations", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ email: z.string().email().optional(), role: z.enum(["partner", "observer"]) }).parse(request.body);
  const code = await createInvitation(userIdOf(request), params.id, body);
  return { code };
});

app.get("/invitations/:code", async (request) => {
  const params = z.object({ code: z.string().min(4) }).parse(request.params);
  return previewInvitation(userIdOf(request), params.code);
});
app.post("/invitations/:code/accept", async (request) => {
  const params = z.object({ code: z.string().min(4) }).parse(request.params);
  const businessId = await acceptInvitation(userIdOf(request), params.code);
  return { businessId };
});

app.post("/businesses/:id/contributions", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({
    kind: z.enum(["money", "property", "work"]),
    amount: z.string(),
    description: z.string().min(1).max(500),
  }).parse(request.body);
  const id = await addContribution(userIdOf(request), params.id, {
    kind: body.kind,
    amountMinor: moneyOf(body.amount),
    description: body.description.trim(),
  });
  return { id };
});
app.post("/contributions/:id/confirm", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await confirmContribution(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/businesses/:id/shares", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ shares: z.array(z.object({ membershipId: z.string().uuid(), shareBp: z.number().int() })) }).parse(request.body);
  await setFixedShares(userIdOf(request), params.id, body.shares);
  return { ok: true };
});
app.post("/businesses/:id/shares/recalculate", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await recalculateShares(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/businesses/:id/shares/accept", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await acceptShares(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/businesses/:id/launch", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await launchBusiness(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/businesses/:id/founder-transfer", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ membershipId: z.string().uuid() }).parse(request.body);
  await proposeFounderTransfer(userIdOf(request), params.id, body.membershipId);
  return { ok: true };
});
app.post("/businesses/:id/founder-transfer/accept", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await acceptFounderTransfer(userIdOf(request), params.id);
  return { ok: true };
});

app.post("/businesses/:id/ledger", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({
    type: z.enum(["income", "expense"]),
    amount: z.string(),
    occurredOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    category: z.string().min(1).max(80),
    comment: z.string().max(2000).optional(),
    correctsEntryId: z.string().uuid().nullable().optional(),
    correctionReason: z.string().max(500).nullable().optional(),
    receiptFileId: z.string().uuid().nullable().optional(),
    clientMutationId: z.string().uuid().nullable().optional(),
  }).parse(request.body);
  const id = await addLedgerEntry(userIdOf(request), params.id, {
    type: body.type,
    amountMinor: moneyOf(body.amount),
    occurredOn: body.occurredOn,
    category: body.category.trim(),
    comment: body.comment?.trim() ?? "",
    correctsEntryId: body.correctsEntryId,
    correctionReason: body.correctionReason,
    receiptFileId: body.receiptFileId,
    clientMutationId: body.clientMutationId,
  });
  return { id };
});

app.post("/businesses/:id/votes", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({
    subject: z.string(),
    text: z.string().max(2000).optional(),
    reservePercent: z.number().int().min(0).max(100).optional(),
    spendLimit: z.string().optional(),
    email: z.string().email().optional(),
    membershipId: z.string().uuid().optional(),
    taskId: z.string().uuid().optional(),
    shares: z.array(z.object({ membershipId: z.string().uuid(), shareBp: z.number().int() })).optional(),
  }).parse(request.body);
  const id = await createVote(userIdOf(request), params.id, {
    subject: body.subject as VoteSubject,
    text: body.text,
    reserveRateBp: body.reservePercent === undefined ? undefined : body.reservePercent * 100,
    spendLimitMinor: body.spendLimit === undefined ? undefined : moneyOf(body.spendLimit),
    email: body.email,
    membershipId: body.membershipId,
    taskId: body.taskId,
    shares: body.shares,
  });
  return { id };
});
app.post("/votes/:id/ballots", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ choice: z.enum(["yes", "no", "skip"]) }).parse(request.body);
  await castBallot(userIdOf(request), params.id, body.choice);
  return { ok: true };
});

app.post("/businesses/:id/periods/calculate", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ early: z.boolean().optional() }).parse(request.body ?? {});
  if (body.early && !config.allowEarlyPeriodClose) throw new AppError(403, "EARLY_CLOSE_DISABLED");
  const id = await calculatePeriodForMember(userIdOf(request), params.id, Boolean(body.early));
  return { id };
});
app.post("/periods/:id/confirm", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await confirmPeriod(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/payouts/:id/mark-paid", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await markPayoutPaid(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/payouts/:id/confirm", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await confirmPayoutReceived(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/exit-settlements/:id/mark-paid", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await markExitPaid(userIdOf(request), params.id);
  return { ok: true };
});
app.post("/exit-settlements/:id/confirm", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  await confirmExitReceived(userIdOf(request), params.id);
  return { ok: true };
});

app.post("/businesses/:id/tasks", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({
    title: z.string().min(1).max(120),
    description: z.string().max(2000).optional(),
    assigneeId: z.string().uuid(),
    dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    cost: z.string().nullable().optional(),
  }).parse(request.body);
  const id = await createTask(userIdOf(request), params.id, {
    title: body.title.trim(),
    description: body.description?.trim() ?? "",
    assigneeId: body.assigneeId,
    dueOn: body.dueOn,
    costMinor: body.cost ? moneyOf(body.cost) : null,
  });
  return { id };
});
app.post("/tasks/:id/status", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ status: z.enum(["in_progress", "done", "cancelled"]) }).parse(request.body);
  await updateTaskStatus(userIdOf(request), params.id, body.status);
  return { ok: true };
});
app.post("/tasks/:id/contribution", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ shares: z.array(z.object({ membershipId: z.string().uuid(), shareBp: z.number().int() })).optional() }).parse(request.body ?? {});
  const id = await proposeTaskContribution(userIdOf(request), params.id, body.shares);
  return { id };
});
app.post("/businesses/:id/messages", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ body: z.string().min(1).max(2000) }).parse(request.body);
  const id = await postMessage(userIdOf(request), params.id, body.body.trim());
  return { id };
});
app.post("/businesses/:id/complaints", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ targetId: z.string().uuid(), reason: z.string().min(1).max(2000) }).parse(request.body);
  const id = await fileComplaint(userIdOf(request), params.id, { targetId: body.targetId, reason: body.reason.trim() });
  return { id };
});

app.post("/businesses/:id/files", async (request) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const part = await request.file();
  if (!part) throw new AppError(400, "VALIDATION");
  const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
  if (!allowed.includes(part.mimetype)) throw new AppError(400, "FILE_TYPE");
  const bytes = await part.toBuffer();
  const key = `${params.id}/${crypto.randomUUID()}`;
  await s3.send(new PutObjectCommand({ Bucket: config.s3.bucket, Key: key, Body: bytes, ContentType: part.mimetype }));
  const id = await recordFile(userIdOf(request), params.id, {
    storageKey: key,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime: part.mimetype,
    size: bytes.length,
    name: part.filename || "file",
  });
  return { id };
});

app.get("/files/:id", async (request, reply) => {
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const file = await getStoredFile(userIdOf(request), params.id);
  const object = await s3.send(new GetObjectCommand({ Bucket: config.s3.bucket, Key: file.storageKey }));
  const bytes = Buffer.from(await object.Body!.transformToByteArray());
  reply.hijack();
  reply.raw.writeHead(200, {
    "content-type": file.mime,
    "content-length": bytes.length,
    "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "access-control-allow-origin": request.headers.origin ?? config.appOrigins[0],
  });
  reply.raw.end(bytes);
  return reply;
});

app.post("/admin/auth/login", async (request) => {
  assertAdminOrigin(request);
  const body = z.object({ email: z.string().email(), password: z.string().min(1), totp: z.string().length(6) }).parse(request.body);
  const admin = await verifyAdmin(body.email, body.password, body.totp, config.adminEmails);
  return issueAdmin(admin.id);
});
app.post("/admin/auth/refresh", async (request) => {
  assertAdminOrigin(request);
  const body = z.object({ refreshToken: z.string() }).parse(request.body);
  const row = await prisma.adminRefreshToken.findUnique({ where: { tokenHash: sha256(body.refreshToken) } });
  if (!row || row.expiresAt.getTime() < Date.now()) throw new AppError(401, "UNAUTHORIZED");
  await prisma.adminRefreshToken.delete({ where: { id: row.id } });
  return issueAdmin(row.adminId);
});
app.post("/admin/auth/logout", async (request) => {
  assertAdminOrigin(request);
  const body = z.object({ refreshToken: z.string() }).parse(request.body);
  await prisma.adminRefreshToken.deleteMany({ where: { tokenHash: sha256(body.refreshToken) } });
  return { ok: true };
});
app.get("/admin/dev/hint", async (request) => {
  assertAdminOrigin(request);
  if (!config.devExposeCodes) throw new AppError(404, "NOT_FOUND");
  const ip = request.ip;
  if (ip !== "127.0.0.1" && ip !== "::1" && ip !== "::ffff:127.0.0.1") throw new AppError(403, "FORBIDDEN");
  return currentAdminCode(config.adminEmails[0] ?? "");
});
app.get("/admin/complaints", async (request) => {
  assertAdminOrigin(request);
  adminIdOf(request);
  return listComplaints();
});
app.post("/admin/complaints/:id/resolve", async (request) => {
  assertAdminOrigin(request);
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ resolution: z.string().min(1).max(2000) }).parse(request.body);
  await resolveComplaint(adminIdOf(request), params.id, body.resolution.trim());
  return { ok: true };
});
app.get("/admin/businesses/:id/chat", async (request) => {
  assertAdminOrigin(request);
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  return adminReadChat(adminIdOf(request), params.id);
});
app.get("/admin/businesses/:id/audit", async (request) => {
  assertAdminOrigin(request);
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  return adminReadAudit(adminIdOf(request), params.id);
});
app.post("/admin/businesses/:id/freeze", async (request) => {
  assertAdminOrigin(request);
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ totp: z.string().length(6), frozen: z.boolean() }).parse(request.body);
  await setBusinessFrozen(adminIdOf(request), params.id, body.frozen, body.totp);
  return { ok: true };
});
app.post("/admin/users/:id/block", async (request) => {
  assertAdminOrigin(request);
  const params = z.object({ id: z.string().uuid() }).parse(request.params);
  const body = z.object({ totp: z.string().length(6), blocked: z.boolean() }).parse(request.body);
  await setUserBlocked(adminIdOf(request), params.id, body.blocked, body.totp);
  return { ok: true };
});
app.get("/admin/users", async (request) => {
  assertAdminOrigin(request);
  adminIdOf(request);
  const query = z.object({ q: z.string().optional() }).parse(request.query);
  return listUsers(query.q ?? "");
});
app.get("/admin/businesses", async (request) => {
  assertAdminOrigin(request);
  adminIdOf(request);
  return listAdminBusinesses();
});
app.get("/admin/settings", async (request) => {
  assertAdminOrigin(request);
  adminIdOf(request);
  return getSettings();
});
app.patch("/admin/settings", async (request) => {
  assertAdminOrigin(request);
  const body = z.object({ supportEmail: z.string().email(), maintenanceMode: z.boolean() }).parse(request.body);
  await updateSettings(adminIdOf(request), body);
  return { ok: true };
});

async function ensureBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: config.s3.bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: config.s3.bucket }));
  }
}

async function main(): Promise<void> {
  try {
    await ensureBucket();
  } catch (error) {
    app.log.error(error);
  }
  await app.listen({ port: config.port, host: config.host });
  console.log(`[skladchina][api] http://${config.host}:${config.port}`);
}

void main();
