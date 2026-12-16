import type { BusinessView } from "./business.js";
import { esc, money, percent } from "./format.js";
import { KIND, label } from "./labels.js";

const COLORS = ["#0f6b4c", "#c4a15a", "#3d6b8c", "#a15c3a", "#6b5b95", "#8d4a62"];

type Slice = { name: string; value: bigint; caption: string; color: string };

function rings(slices: Slice[]): string {
  const total = slices.reduce((sum, slice) => sum + slice.value, 0n);
  if (total <= 0n) return "";
  const radius = 36;
  const circumference = 2 * Math.PI * radius;
  let cursor = 0;
  return slices
    .map((slice) => {
      const length = (Number(slice.value) / Number(total)) * circumference;
      const dash = `${length.toFixed(2)} ${(circumference - length).toFixed(2)}`;
      const circle = `<circle cx="60" cy="60" r="${radius}" fill="none" stroke="${slice.color}" stroke-width="18" stroke-dasharray="${dash}" stroke-dashoffset="${(-cursor).toFixed(2)}" transform="rotate(-90 60 60)"></circle>`;
      cursor += length;
      return circle;
    })
    .join("");
}

function donut(title: string, slices: Slice[]): string {
  const painted = slices.filter((slice) => slice.value > 0n);
  if (painted.length === 0) return "";
  const legend = painted
    .map(
      (slice) =>
        `<li><i style="background:${slice.color}"></i><span>${esc(slice.name)}</span><b>${esc(slice.caption)}</b></li>`,
    )
    .join("");
  return `
    <figure class="chart">
      <figcaption>${esc(title)}</figcaption>
      <div class="chart-body">
        <svg class="donut" viewBox="0 0 120 120" role="img" aria-label="${esc(title)}">
          <circle cx="60" cy="60" r="36" fill="none" stroke="#efe8da" stroke-width="18"></circle>
          ${rings(painted)}
          <circle cx="60" cy="60" r="24" fill="#fffaf3"></circle>
        </svg>
        <ul class="legend">${legend}</ul>
      </div>
    </figure>`;
}

function bars(title: string, slices: Slice[]): string {
  const painted = slices.filter((slice) => slice.value > 0n);
  if (painted.length === 0) return "";
  const max = painted.reduce((peak, slice) => (slice.value > peak ? slice.value : peak), 1n);
  const rows = painted
    .map((slice) => {
      const width = Math.max(4, Math.round((Number(slice.value) / Number(max)) * 100));
      return `
        <div class="bar-row">
          <span>${esc(slice.name)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${width}%;background:${slice.color}"></div></div>
          <b>${esc(slice.caption)}</b>
        </div>`;
    })
    .join("");
  return `
    <figure class="chart">
      <figcaption>${esc(title)}</figcaption>
      <div class="bars">${rows}</div>
    </figure>`;
}

function shareSlices(view: BusinessView): Slice[] {
  const lines = view.shareTable?.lines?.length
    ? view.shareTable.lines
    : view.members
        .filter((member) => member.role === "founder" || member.role === "partner")
        .map((member) => ({ displayName: member.displayName, shareBp: member.shareBp }));
  return lines
    .filter((line) => line.shareBp > 0)
    .map((line, index) => ({
      name: line.displayName || "Партнёр",
      value: BigInt(line.shareBp),
      caption: percent(line.shareBp),
      color: COLORS[index % COLORS.length],
    }));
}

function contributionSlices(view: BusinessView): Slice[] {
  const totals = new Map<string, bigint>();
  for (const item of view.contributions) {
    if (!item.confirmedAt) continue;
    const key = `${item.displayName} · ${label(KIND, item.kind)}`;
    totals.set(key, (totals.get(key) ?? 0n) + BigInt(item.amountMinor));
  }
  return [...totals.entries()].map(([name, value], index) => ({
    name,
    value,
    caption: money(value.toString(), view.business.currency),
    color: COLORS[index % COLORS.length],
  }));
}

function cashSlices(view: BusinessView): Slice[] {
  const totals = new Map<string, { type: string; amount: bigint }>();
  for (const entry of view.ledger) {
    if (entry.status !== "posted") continue;
    const key = `${label(KIND, entry.type)} · ${entry.category}`;
    const current = totals.get(key) ?? { type: entry.type, amount: 0n };
    current.amount += BigInt(entry.amountMinor);
    totals.set(key, current);
  }
  return [...totals.entries()].map(([name, row], index) => ({
    name,
    value: row.amount,
    caption: money(row.amount.toString(), view.business.currency),
    color: row.type === "income" ? "#0f6b4c" : index % 2 === 0 ? "#a15c3a" : "#c4a15a",
  }));
}

function splitSlices(view: BusinessView): Slice[] {
  const income = BigInt(view.live.incomeMinor);
  const expense = BigInt(view.live.expenseMinor);
  const profit = income - expense + BigInt(view.business.lossCarryMinor);
  if (profit <= 0n) return [];
  const reserve = (profit * BigInt(view.business.reserveRateBp)) / 10_000n;
  const distributable = profit - reserve;
  const shares = shareSlices(view);
  const payouts = shares.map((slice) => {
    const amount = (distributable * slice.value) / 10_000n;
    return { ...slice, value: amount, caption: money(amount.toString(), view.business.currency) };
  });
  const paid = payouts.reduce((sum, slice) => sum + slice.value, 0n);
  const reserveTotal = reserve + (distributable - paid);
  return [
    ...payouts.filter((slice) => slice.value > 0n),
    {
      name: "Резерв",
      value: reserveTotal,
      caption: money(reserveTotal.toString(), view.business.currency),
      color: "#1f3d34",
    },
  ];
}

export function demoCharts(view: BusinessView): string {
  const currency = view.business.currency;
  const income = money(view.live.incomeMinor, currency);
  const expense = money(view.live.expenseMinor, currency);
  return `
    <div class="charts">
      ${donut("Доли партнёров", shareSlices(view))}
      ${bars("Подтверждённые вклады", contributionSlices(view))}
      ${bars("Касса: доходы и расходы", cashSlices(view))}
      ${bars("Как делилась бы прибыль по текущей кассе", splitSlices(view))}
    </div>
    <p class="note">Диаграммы только для демо. Доли — в процентах бизнеса. Прибыль посчитана как доход ${income} минус расход ${expense}, затем резерв ${percent(view.business.reserveRateBp)}. Это не закрытый отчётный период.</p>
  `;
}
