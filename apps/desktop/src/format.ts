export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function money(minor: string, currency: string): string {
  const value = BigInt(minor);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const frac = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole},${frac} ${currency}`;
}

export function percent(basisPoints: number): string {
  const negative = basisPoints < 0;
  const abs = Math.abs(basisPoints);
  return `${negative ? "-" : ""}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, "0")}%`;
}

export function percentToBp(raw: string): number {
  const value = Number(raw.trim().replace(",", "."));
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100);
}

export function when(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });
}

export function textOf(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function sharesFrom(data: FormData): { membershipId: string; shareBp: number }[] {
  const shares: { membershipId: string; shareBp: number }[] = [];
  data.forEach((value, key) => {
    if (key.startsWith("bp_") && typeof value === "string") {
      shares.push({ membershipId: key.slice(3), shareBp: percentToBp(value) });
    }
  });
  return shares;
}
