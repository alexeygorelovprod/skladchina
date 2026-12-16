import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export function newId(): string {
  return crypto.randomUUID();
}

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function makeCode(length = 8): string {
  let code = "";
  for (let index = 0; index < length; index += 1) code += alphabet[randomInt(alphabet.length)];
  return code;
}

export function hashValue(value: string, pepper: string): string {
  return createHash("sha256").update(`${pepper}:${value}`).digest("hex");
}

export function sameHash(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function tr(locale: string, ru: string, en: string): string {
  return locale === "en" ? en : ru;
}
