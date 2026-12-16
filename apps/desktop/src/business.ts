import { demoCharts } from "./charts.js";
import { esc, money, percent, when } from "./format.js";
import { BLOCKER, KIND, MEMBER, ROLE, STATUS, SUBJECT, label } from "./labels.js";

export type Member = {
  id: string;
  userId: string;
  role: string;
  status: string;
  shareBp: number;
  displayName: string;
  email: string | null;
};

export type BusinessView = {
  business: {
    id: string;
    name: string;
    currency: string;
    shareMode: string;
    reserveRateBp: number;
    spendLimitMinor: string;
    periodKind: string;
    status: string;
    lossCarryMinor: string;
    reserveBalanceMinor: string;
    isDemo: boolean;
    periodStartsOn: string | null;
    periodEndsOn: string | null;
    pendingFounderMembershipId: string | null;
  };
  me: { membershipId: string; userId: string; role: string; status: string; shareBp: number } | null;
  members: Member[];
  shareTable: {
    version: number;
    lines: { membershipId: string; shareBp: number; displayName: string }[];
    acceptedMembershipIds: string[];
  } | null;
  launchBlockers: string[];
  contributions: {
    id: string;
    displayName: string;
    kind: string;
    amountMinor: string;
    description: string;
    confirmedAt: string | null;
    confirmations: string[];
  }[];
  live: { incomeMinor: string; expenseMinor: string };
  ledger: {
    id: string;
    type: string;
    amountMinor: string;
    occurredOn: string;
    category: string;
    comment: string;
    authorName: string;
    status: string;
  }[];
  votes: {
    id: string;
    subject: string;
    status: string;
    yesBp: number;
    noBp: number;
    quorumBp: number;
    thresholdBp: number;
    myChoice: string | null;
    payload: Record<string, unknown>;
  }[];
  periods: {
    id: string;
    startsOn: string;
    endsOn: string;
    status: string;
    incomeMinor: string;
    expenseMinor: string;
    profitMinor: string;
    reserveMinor: string;
    distributableMinor: string;
    confirmations: string[];
    payouts: { id: string; userId: string; displayName: string; amountMinor: string; status: string }[];
  }[];
  exitSettlements: { id: string; userId: string; displayName: string; amountMinor: string; status: string }[];
  tasks: {
    id: string;
    title: string;
    description: string;
    assigneeId: string;
    assigneeName: string;
    dueOn: string | null;
    status: string;
    costMinor: string | null;
  }[];
  messages: { body: string; authorName: string; createdAt: string }[];
  files: { id: string; name: string; size: number }[];
  audit: { action: string; createdAt: string }[];
  capabilities: {
    canWrite: boolean;
    canManageDraft: boolean;
    canLaunch: boolean;
    canVote: boolean;
    canChat: boolean;
    canSeePrivate: boolean;
  };
};

const TABS = [
  ["overview", "Обзор"],
  ["contributions", "Вклады"],
  ["ledger", "Касса"],
  ["votes", "Голоса"],
  ["period", "Период"],
  ["tasks", "Задачи"],
  ["talk", "Общение"],
];

function partners(view: BusinessView): Member[] {
  return view.members.filter((member) => member.status === "active" && (member.role === "founder" || member.role === "partner"));
}

function voteText(vote: BusinessView["votes"][number], currency: string): string {
  const payload = vote.payload ?? {};
  const parts: string[] = [];
  if (typeof payload.text === "string" && payload.text) parts.push(payload.text);
  if (typeof payload.email === "string") parts.push(payload.email);
  if (typeof payload.reserveRateBp === "number") parts.push(`резерв ${percent(payload.reserveRateBp)}`);
  if (typeof payload.spendLimitMinor === "string") parts.push(`лимит ${money(payload.spendLimitMinor, currency)}`);
  if (typeof payload.amountMinor === "string") parts.push(money(payload.amountMinor, currency));
  return parts.join(" · ");
}

function overview(view: BusinessView): string {
  const business = view.business;
  const currency = business.currency;
  const balance = (BigInt(view.live.incomeMinor) - BigInt(view.live.expenseMinor)).toString();
  const accepted = new Set(view.shareTable?.acceptedMembershipIds ?? []);
  const myLine = view.me && view.shareTable?.lines.some((line) => line.membershipId === view.me?.membershipId);
  const shareRows = (view.shareTable?.lines ?? [])
    .map((line) => `<tr><td>${esc(line.displayName)}</td><td>${percent(line.shareBp)}</td><td>${accepted.has(line.membershipId) ? "принял" : "ещё нет"}</td></tr>`)
    .join("");
  const shareInputs = partners(view)
    .map((member) => `<label>${esc(member.displayName)}, %<input name="bp_${member.id}" value="${(member.shareBp / 100).toFixed(2)}"></label>`)
    .join("");
  const others = partners(view).filter((member) => member.id !== view.me?.membershipId);
  return `
    <div class="stats">
      <div>Доходы<br><b>${money(view.live.incomeMinor, currency)}</b></div>
      <div>Расходы<br><b>${money(view.live.expenseMinor, currency)}</b></div>
      <div>Сальдо периода<br><b>${money(balance, currency)}</b></div>
      <div>Резерв<br><b>${money(business.reserveBalanceMinor, currency)}</b></div>
    </div>
    ${business.isDemo ? demoCharts(view) : ""}
    <p class="note">
      Доли: ${label(KIND, business.shareMode)}. Резерв ${percent(business.reserveRateBp)}.
      Лимит расхода без голосования: ${money(business.spendLimitMinor, currency)}.
      Период: ${label(KIND, business.periodKind)}${business.periodStartsOn ? ` (${esc(business.periodStartsOn)} — ${esc(business.periodEndsOn)})` : ""}.
      ${business.isDemo ? "Это демо-витрина, записи менять нельзя." : ""}
    </p>
    <h2>Участники</h2>
    <table>
      <tr><th>Имя</th><th>Роль</th><th>Доля</th><th>Статус</th></tr>
      ${view.members.map((member) => `<tr><td>${esc(member.displayName)}<div class="note">${esc(member.email ?? "")}</div></td><td>${label(ROLE, member.role)}</td><td>${percent(member.shareBp)}</td><td>${label(MEMBER, member.status)}</td></tr>`).join("")}
    </table>
    ${view.capabilities.canManageDraft ? `
      <form data-action="invite" class="row">
        <label>Почта, можно пустой<input name="email" type="email"></label>
        <label>Роль
          <select name="role"><option value="partner">партнёр</option><option value="observer">наблюдатель</option></select>
        </label>
        <button>Создать приглашение</button>
      </form>` : ""}
    <h2>Доли, версия ${view.shareTable?.version ?? "—"}</h2>
    ${shareRows ? `<table><tr><th>Участник</th><th>Доля</th><th>Согласие</th></tr>${shareRows}</table>` : `<p class="note">Таблица долей ещё не предложена.</p>`}
    ${view.business.status === "draft" && myLine && view.me && !accepted.has(view.me.membershipId) ? `<button type="button" data-action="accept-shares">Принять доли</button>` : ""}
    ${view.capabilities.canManageDraft && business.shareMode === "by_contribution" ? `<p><button type="button" data-action="recalculate">Пересчитать доли по вкладам</button></p>` : ""}
    ${view.capabilities.canManageDraft && business.shareMode === "fixed" ? `
      <form data-action="fixed-shares">
        <p class="note">Укажите проценты. Сумма должна быть ровно 100.</p>
        ${shareInputs}
        <button>Предложить доли</button>
      </form>` : ""}
    <h2>Запуск</h2>
    ${view.launchBlockers.length ? `<ul>${view.launchBlockers.map((item) => `<li>${esc(label(BLOCKER, item))}</li>`).join("")}</ul>` : `<p class="note">Препятствий для запуска нет.</p>`}
    ${view.capabilities.canLaunch ? `<button type="button" data-action="launch">Запустить бизнес</button>` : ""}
    ${view.me?.role === "founder" && business.status === "active" && !business.isDemo ? `
      <h2>Передача роли</h2>
      <form data-action="transfer" class="row">
        <label>Новый основатель
          <select name="membershipId">${others.map((member) => `<option value="${member.id}">${esc(member.displayName)}</option>`).join("")}</select>
        </label>
        <button>Предложить</button>
      </form>` : ""}
    ${view.me && business.pendingFounderMembershipId === view.me.membershipId ? `<button type="button" data-action="accept-transfer">Принять роль основателя</button>` : ""}
    ${view.capabilities.canSeePrivate ? `<h2>Журнал</h2>${view.audit.slice(0, 8).map((event) => `<div class="note">${esc(when(event.createdAt))} — ${esc(event.action)}</div>`).join("") || `<p class="note">Событий пока нет.</p>`}` : ""}
  `;
}

function contributions(view: BusinessView): string {
  const currency = view.business.currency;
  const mine = view.me?.membershipId;
  const rows = view.contributions.map((item) => `
    <tr>
      <td>${esc(item.displayName)}</td>
      <td>${label(KIND, item.kind)}</td>
      <td>${money(item.amountMinor, currency)}</td>
      <td>${esc(item.description)}</td>
      <td>${item.confirmedAt ? "подтверждён" : `ждёт (${item.confirmations.length})`}</td>
      <td>${!item.confirmedAt && mine && view.capabilities.canWrite && !item.confirmations.includes(mine) ? `<button type="button" data-action="confirm-contribution" data-id="${item.id}">Подтвердить</button>` : ""}</td>
    </tr>`).join("");
  return `
    ${rows ? `<table><tr><th>Кто</th><th>Вид</th><th>Сумма</th><th>Описание</th><th>Статус</th><th></th></tr>${rows}</table>` : `<p class="note">Вкладов пока нет.</p>`}
    ${view.business.status === "draft" && view.capabilities.canWrite ? `
      <form data-action="contribution">
        <div class="grid">
          <label>Вид
            <select name="kind"><option value="money">деньги</option><option value="property">имущество</option><option value="work">работа</option></select>
          </label>
          <label>Сумма<input name="amount" placeholder="10000.00" required></label>
        </div>
        <label>Описание<input name="description" required></label>
        <button>Добавить вклад</button>
      </form>
      <p class="note">Деньги подтверждаются сразу. Имущество и работу должны подтвердить все партнёры.</p>` : ""}
  `;
}

function ledger(view: BusinessView): string {
  const currency = view.business.currency;
  const today = new Date().toISOString().slice(0, 10);
  const rows = view.ledger.map((entry) => `
    <tr>
      <td>${esc(entry.occurredOn)}</td>
      <td>${label(KIND, entry.type)}</td>
      <td>${money(entry.amountMinor, currency)}</td>
      <td>${esc(entry.category)}<div class="note">${esc(entry.comment)}</div></td>
      <td>${esc(entry.authorName)}</td>
      <td>${label(STATUS, entry.status)}</td>
    </tr>`).join("");
  return `
    ${rows ? `<table><tr><th>Дата</th><th>Тип</th><th>Сумма</th><th>Статья</th><th>Автор</th><th>Статус</th></tr>${rows}</table>` : `<p class="note">Записей в кассе нет.</p>`}
    ${view.business.status === "active" && view.capabilities.canWrite ? `
      <form data-action="ledger">
        <div class="grid">
          <label>Тип<select name="type"><option value="income">доход</option><option value="expense">расход</option></select></label>
          <label>Сумма<input name="amount" required placeholder="2500.00"></label>
          <label>Дата<input name="occurredOn" type="date" value="${today}" required></label>
          <label>Статья<input name="category" required placeholder="продажи"></label>
        </div>
        <label>Комментарий<input name="comment"></label>
        <button>Записать</button>
      </form>
      <p class="note">Расход выше лимита не проводится сразу: по нему открывается голосование.</p>` : ""}
  `;
}

function votes(view: BusinessView): string {
  if (view.business.isDemo) return `<p class="note">В демо-витрине голосования скрыты.</p>`;
  const currency = view.business.currency;
  const rows = view.votes.map((vote) => `
    <tr>
      <td>${esc(label(SUBJECT, vote.subject))}<div class="note">${esc(voteText(vote, currency))}</div></td>
      <td>${label(STATUS, vote.status)}</td>
      <td>за ${percent(vote.yesBp)} / против ${percent(vote.noBp)}<div class="note">кворум ${percent(vote.quorumBp)}, порог ${percent(vote.thresholdBp)}</div></td>
      <td>${vote.myChoice ? label({ yes: "за", no: "против", skip: "воздержался" }, vote.myChoice) : (view.capabilities.canVote && vote.status === "open" ? `
        <button type="button" data-action="ballot" data-id="${vote.id}" data-choice="yes">За</button>
        <button type="button" data-action="ballot" data-id="${vote.id}" data-choice="no">Против</button>
        <button type="button" class="quiet" data-action="ballot" data-id="${vote.id}" data-choice="skip">Воздержался</button>` : "")}
      </td>
    </tr>`).join("");
  const memberOptions = partners(view).filter((member) => member.id !== view.me?.membershipId)
    .map((member) => `<option value="${member.id}">${esc(member.displayName)}</option>`).join("");
  const shareInputs = partners(view)
    .map((member) => `<label>${esc(member.displayName)}, %<input name="bp_${member.id}" value="${(member.shareBp / 100).toFixed(2)}"></label>`)
    .join("");
  return `
    ${rows ? `<table><tr><th>Вопрос</th><th>Статус</th><th>Голоса</th><th></th></tr>${rows}</table>` : `<p class="note">Голосований нет.</p>`}
    ${view.capabilities.canVote ? `
      <form data-action="vote">
        <label>Тема
          <select name="subject">
            <option value="reserve_rate">Размер резерва</option>
            <option value="spend_limit">Лимит расхода</option>
            <option value="admit_partner">Принять партнёра</option>
            <option value="observer_appoint">Назначить наблюдателя</option>
            <option value="exclude_partner">Исключить партнёра</option>
            <option value="share_change">Изменить доли</option>
            <option value="task_rules">Правила задач</option>
            <option value="period_rules">Правила периода</option>
            <option value="close_business">Закрыть бизнес</option>
          </select>
        </label>
        <div id="vote-fields" data-subject="reserve_rate">
          <label class="extra for-reserve">Новый резерв, %<input name="reservePercent" value="10"></label>
          <label class="extra for-limit">Новый лимит<input name="spendLimit" placeholder="5000.00"></label>
          <label class="extra for-email">Почта<input name="email" type="email"></label>
          <label class="extra for-member">Участник<select name="membershipId">${memberOptions}</select></label>
          <div class="extra for-shares">${shareInputs}</div>
          <label class="extra for-text">Текст<input name="text"></label>
        </div>
        <button>Открыть голосование</button>
      </form>` : ""}
  `;
}

function canMarkPaid(view: BusinessView, userId: string): boolean {
  if (!view.me || view.me.userId === userId) {
    const others = partners(view).filter((member) => member.userId !== userId);
    return others.length === 0 && view.me?.userId === userId;
  }
  return true;
}

function period(view: BusinessView): string {
  const currency = view.business.currency;
  const blocks = view.periods.map((item) => {
    const payouts = item.payouts.map((payout) => `
      <li>${esc(payout.displayName)}: ${money(payout.amountMinor, currency)} — ${label(STATUS, payout.status)}
        ${payout.status === "obligated" && view.capabilities.canWrite && canMarkPaid(view, payout.userId) ? `<button type="button" data-action="payout-paid" data-id="${payout.id}">Отметить выплату</button>` : ""}
        ${payout.status === "marked_paid" && view.me?.userId === payout.userId ? `<button type="button" data-action="payout-confirm" data-id="${payout.id}">Деньги получил</button>` : ""}
      </li>`).join("");
    const confirmed = view.me ? item.confirmations.includes(view.me.membershipId) : false;
    return `
      <div class="card">
        <b>${esc(item.startsOn)} — ${esc(item.endsOn)}</b> · ${label(STATUS, item.status)}
        <p>Доход ${money(item.incomeMinor, currency)}, расход ${money(item.expenseMinor, currency)}, прибыль ${money(item.profitMinor, currency)}, резерв ${money(item.reserveMinor, currency)}, к дележу ${money(item.distributableMinor, currency)}.</p>
        ${payouts ? `<ul>${payouts}</ul>` : ""}
        ${item.status === "calculated" && view.capabilities.canWrite && !confirmed ? `<button type="button" data-action="confirm-period" data-id="${item.id}">Подтвердить период</button>` : ""}
      </div>`;
  }).join("");
  const exits = view.exitSettlements.map((item) => `
    <li>${esc(item.displayName)}: ${money(item.amountMinor, currency)} — ${label(STATUS, item.status)}
      ${item.status === "obligated" && view.capabilities.canWrite && canMarkPaid(view, item.userId) ? `<button type="button" data-action="exit-paid" data-id="${item.id}">Отметить выплату</button>` : ""}
      ${item.status === "marked_paid" && view.me?.userId === item.userId ? `<button type="button" data-action="exit-confirm" data-id="${item.id}">Деньги получил</button>` : ""}
    </li>`).join("");
  return `
    ${view.business.status === "active" && view.capabilities.canWrite ? `<p><button type="button" data-action="calculate">Посчитать период</button></p><p class="note">В учебном режиме период можно закрыть до конца месяца.</p>` : ""}
    ${blocks || `<p class="note">Периоды ещё не считались.</p>`}
    ${exits ? `<h2>Выплаты при выходе</h2><ul>${exits}</ul>` : ""}
  `;
}

function tasks(view: BusinessView): string {
  if (view.business.isDemo) return `<p class="note">В демо-витрине задачи скрыты.</p>`;
  const currency = view.business.currency;
  const rows = view.tasks.map((task) => `
    <tr>
      <td>${esc(task.title)}<div class="note">${esc(task.description)}</div></td>
      <td>${esc(task.assigneeName)}</td>
      <td>${esc(task.dueOn ?? "")}</td>
      <td>${task.costMinor ? money(task.costMinor, currency) : ""}</td>
      <td>${label(STATUS, task.status)}</td>
      <td>
        ${task.status === "new" && view.capabilities.canWrite ? `<button type="button" data-action="task" data-id="${task.id}" data-status="in_progress">В работу</button>` : ""}
        ${task.status === "in_progress" && view.capabilities.canWrite ? `<button type="button" data-action="task" data-id="${task.id}" data-status="done">Готово</button>` : ""}
        ${(task.status === "new" || task.status === "in_progress") && view.capabilities.canWrite ? `<button type="button" class="quiet" data-action="task" data-id="${task.id}" data-status="cancelled">Отменить</button>` : ""}
        ${task.status === "done" && task.costMinor && view.capabilities.canVote ? `<button type="button" data-action="task-contribution" data-id="${task.id}">Учесть как вклад</button>` : ""}
      </td>
    </tr>`).join("");
  const options = partners(view).map((member) => `<option value="${member.id}">${esc(member.displayName)}</option>`).join("");
  return `
    ${rows ? `<table><tr><th>Задача</th><th>Исполнитель</th><th>Срок</th><th>Оценка</th><th>Статус</th><th></th></tr>${rows}</table>` : `<p class="note">Задач нет.</p>`}
    ${view.business.status === "active" && view.capabilities.canWrite ? `
      <form data-action="create-task">
        <label>Название<input name="title" required></label>
        <label>Описание<textarea name="description"></textarea></label>
        <div class="grid">
          <label>Исполнитель<select name="assigneeId">${options}</select></label>
          <label>Срок<input name="dueOn" type="date"></label>
          <label>Оценка вклада, можно пусто<input name="cost" placeholder="1500.00"></label>
        </div>
        <button>Поставить задачу</button>
      </form>` : ""}
  `;
}

function talk(view: BusinessView): string {
  if (view.business.isDemo) return `<p class="note">В демо-витрине переписка скрыта.</p>`;
  const messages = view.messages.map((message) => `<p><b>${esc(message.authorName || "участник")}</b> <span class="note">${esc(when(message.createdAt))}</span><br>${esc(message.body)}</p>`).join("");
  const files = view.files.map((file) => `<li><button type="button" class="quiet" data-action="download" data-id="${file.id}" data-name="${esc(file.name)}">${esc(file.name)}</button> <span class="note">${file.size} байт</span></li>`).join("");
  const targets = view.members.filter((member) => member.userId !== view.me?.userId)
    .map((member) => `<option value="${member.userId}">${esc(member.displayName)}</option>`).join("");
  return `
    <div class="chat">${messages || `<p class="note">Сообщений нет.</p>`}</div>
    ${view.capabilities.canChat ? `
      <form data-action="message" class="row">
        <label>Сообщение<input name="body" required></label>
        <button>Отправить</button>
      </form>` : ""}
    <h2>Файлы</h2>
    ${files ? `<ul>${files}</ul>` : `<p class="note">Файлов нет.</p>`}
    ${view.capabilities.canWrite ? `
      <form data-action="upload">
        <label>Чек или документ, до 5 МБ<input name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required></label>
        <button>Загрузить</button>
      </form>` : ""}
    ${view.capabilities.canWrite && targets ? `
      <h2>Жалоба администратору</h2>
      <form data-action="complaint">
        <label>На кого<select name="targetId">${targets}</select></label>
        <label>Причина<textarea name="reason" required></textarea></label>
        <button class="warn">Отправить жалобу</button>
      </form>` : ""}
  `;
}

export function renderBusiness(view: BusinessView, tab: string): string {
  const current = TABS.some(([id]) => id === tab) ? tab : "overview";
  const body = {
    overview: overview(view),
    contributions: contributions(view),
    ledger: ledger(view),
    votes: votes(view),
    period: period(view),
    tasks: tasks(view),
    talk: talk(view),
  }[current] ?? overview(view);
  const tabs = TABS.map(([id, title]) => `<button type="button" data-action="tab" data-id="${id}" ${id === current ? `aria-current="page"` : ""}>${title}</button>`).join("");
  return `
    <h1>${esc(view.business.name)}</h1>
    <p class="note">${label(STATUS, view.business.status)} · ${esc(view.business.currency)}${view.me ? ` · вы ${label(ROLE, view.me.role)}, доля ${percent(view.me.shareBp)}` : ""}</p>
    <div class="tabs">${tabs}</div>
    <section class="card">${body}</section>
  `;
}
