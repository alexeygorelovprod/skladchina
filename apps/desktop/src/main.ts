// Экраны: вход по коду, список бизнесов, карточка бизнеса и демо-витрина.
import { ApiError } from "@skladchina/api-client";
import { call, downloadFile, errorText, loggedIn, saveTokens, api } from "./api.js";
import { renderBusiness, type BusinessView } from "./business.js";
import { esc, percent, sharesFrom, textOf, when } from "./format.js";
import { ERRORS, ROLE, STATUS, label } from "./labels.js";

type Me = { id: string; email: string; displayName: string; phone: string | null; locale: string };
type Biz = { id: string; name: string; status: string; currency: string; role: string; shareBp: number };
type Note = { id: string; title: string; body: string; readAt: string | null; createdAt: string };
type Invite = { code: string; businessName: string; role: string; email: string | null };
type Meta = { maintenanceMode?: boolean; supportEmail?: string; devExposeCodes?: boolean };

let errorTextShown = "";
let infoText = "";
let loginEmail = "";
let devCode = "";
let invite: Invite | null = null;
let tab = "overview";
let busy = false;

function message(error: unknown): string {
  const code = error instanceof ApiError ? error.code : errorText(error);
  return ERRORS[code] ?? code;
}

function layout(body: string): string {
  return `
    <header>
      <a href="#/">Складчина</a>
      <nav>
        <a href="#/demo">Демо</a>
        <a href="http://127.0.0.1:5174">Администратор</a>
        ${loggedIn() ? `<button type="button" class="quiet" data-action="logout">Выйти</button>` : ""}
      </nav>
    </header>
    <main>
      ${errorTextShown ? `<p class="error">${esc(errorTextShown)}</p>` : ""}
      ${infoText ? `<p class="note">${esc(infoText)}</p>` : ""}
      ${body}
    </main>
  `;
}

function loginForm(meta: Meta | null): string {
  return `
    <h1>Вход</h1>
    <p class="note">Код приходит на почту. ${meta?.devExposeCodes === false ? "Введите его из письма." : "В учебном режиме код появится на этой странице."}</p>
    ${meta?.maintenanceMode ? `<p class="error">Сервис на обслуживании. Новые действия могут не проходить.</p>` : ""}
    <form data-action="request-code" class="card">
      <label>Почта<input name="email" type="email" required></label>
      <button>Получить код</button>
    </form>
    <form data-action="verify" class="card">
      ${devCode ? `<p>Код для входа: <b>${esc(devCode)}</b></p>` : ""}
      <label>Почта<input name="email" type="email" value="${esc(loginEmail)}" required></label>
      <label>Код<input name="code" inputmode="numeric" maxlength="6" value="${esc(devCode)}" required></label>
      <label>Имя, если входите впервые<input name="displayName"></label>
      <button>Войти</button>
    </form>
  `;
}

async function home(): Promise<string> {
  const me = await call<Me>("GET", "/me");
  const businesses = await call<Biz[]>("GET", "/businesses");
  const notes = await call<Note[]>("GET", "/notifications");
  const rows = businesses.map((item) => `
    <tr>
      <td><a href="#/b/${item.id}">${esc(item.name)}</a></td>
      <td>${label(STATUS, item.status)}</td>
      <td>${label(ROLE, item.role)}</td>
      <td>${percent(item.shareBp)}</td>
      <td>${esc(item.currency)}</td>
    </tr>`).join("");
  const noteRows = notes.map((note) => `
    <li class="${note.readAt ? "" : "unread"}">${esc(note.title)} — ${esc(note.body)}
      <span class="note">${esc(when(note.createdAt))}</span>
      ${note.readAt ? "" : `<button type="button" class="quiet" data-action="read" data-id="${note.id}">Прочитано</button>`}
    </li>`).join("");
  return `
    <h1>Мои бизнесы</h1>
    <p class="note">${esc(me.displayName)} · ${esc(me.email)}</p>
    ${rows ? `<table><tr><th>Название</th><th>Статус</th><th>Роль</th><th>Доля</th><th>Валюта</th></tr>${rows}</table>` : `<p class="note">Пока пусто. Создайте бизнес или примите приглашение.</p>`}
    <div class="grid">
      <form data-action="create" class="card">
        <h2>Новый бизнес</h2>
        <label>Название<input name="name" required minlength="2"></label>
        <label>Валюта<select name="currency"><option>RUB</option><option>USD</option><option>EUR</option></select></label>
        <label>Доли
          <select name="shareMode">
            <option value="by_contribution">по вкладам</option>
            <option value="fixed">фиксированные</option>
          </select>
        </label>
        <label>Резерв, %<input name="reservePercent" type="number" min="0" max="100" value="10"></label>
        <label>Лимит расхода<input name="spendLimit" value="5000.00"></label>
        <label>Период
          <select name="periodKind"><option value="month">месяц</option><option value="quarter">квартал</option></select>
        </label>
        <button>Создать</button>
      </form>
      <div class="card">
        <h2>Приглашение</h2>
        <form data-action="preview-invite" class="row">
          <label>Код<input name="code" required></label>
          <button>Проверить</button>
        </form>
        ${invite ? `<p>${esc(invite.businessName)}, роль: ${label(ROLE, invite.role)}. ${invite.email ? `Почта: ${esc(invite.email)}` : "Код общий."}</p><button type="button" data-action="accept-invite" data-id="${esc(invite.code)}">Принять</button>` : ""}
        <h2>Профиль</h2>
        <form data-action="profile">
          <label>Имя<input name="displayName" value="${esc(me.displayName)}"></label>
          <label>Телефон<input name="phone" value="${esc(me.phone ?? "")}"></label>
          <label>Язык
            <select name="locale">
              <option value="ru" ${me.locale === "ru" ? "selected" : ""}>русский</option>
              <option value="en" ${me.locale === "en" ? "selected" : ""}>english</option>
            </select>
          </label>
          <button>Сохранить</button>
        </form>
        <p><button type="button" class="warn" data-action="delete-me">Удалить учётную запись</button></p>
      </div>
    </div>
    <h2>Уведомления</h2>
    ${noteRows ? `<ul>${noteRows}</ul><button type="button" class="quiet" data-action="read-all">Прочитать все</button>` : `<p class="note">Новых уведомлений нет.</p>`}
  `;
}

async function paint(): Promise<void> {
  const root = document.querySelector("#app");
  if (!root) return;
  document.title = "Складчина";
  if (location.hash.startsWith("#/demo")) {
    const view = await call<BusinessView>("GET", "/demo");
    document.title = `${view.business.name} — Складчина`;
    root.innerHTML = layout(renderBusiness(view, tab));
    return;
  }
  if (!loggedIn()) {
    let meta: Meta | null = null;
    try {
      meta = await call<Meta>("GET", "/meta");
    } catch (error) {
      errorTextShown = message(error);
    }
    root.innerHTML = layout(loginForm(meta));
    return;
  }
  const match = location.hash.match(/^#\/b\/([0-9a-f-]{36})$/i);
  if (match) {
    const view = await call<BusinessView>("GET", `/businesses/${match[1]}`);
    document.title = `${view.business.name} — Складчина`;
    root.innerHTML = layout(renderBusiness(view, tab));
    return;
  }
  root.innerHTML = layout(await home());
}

async function perform(action: string, data: FormData, source: HTMLElement): Promise<void> {
  if (action === "request-code") {
    const email = textOf(data, "email");
    loginEmail = email;
    const result = await call<{ devCode?: string }>("POST", "/auth/email/request", { email });
    devCode = result.devCode ?? "";
    infoText = devCode ? "Код показан ниже." : "Код отправлен.";
    return;
  }
  if (action === "verify") {
    const body: { email: string; code: string; displayName?: string } = {
      email: textOf(data, "email"),
      code: textOf(data, "code"),
    };
    const name = textOf(data, "displayName");
    if (name) body.displayName = name;
    const tokens = await call<{ accessToken: string; refreshToken: string }>("POST", "/auth/email/verify", body);
    saveTokens(tokens);
    devCode = "";
    infoText = "";
    if (!location.hash || location.hash === "#/demo") location.hash = "#/";
    return;
  }
  if (action === "logout") {
    const refreshToken = api.getRefreshToken();
    if (refreshToken) {
      try {
        await api.request("POST", "/auth/logout", { refreshToken });
      } catch {
        /* выходим локально даже если сервер уже забыл сессию */
      }
    }
    saveTokens(null);
    location.hash = "#/";
    return;
  }
  if (action === "create") {
    const created = await call<{ id: string }>("POST", "/businesses", {
      name: textOf(data, "name"),
      currency: textOf(data, "currency"),
      shareMode: textOf(data, "shareMode"),
      reservePercent: Number(textOf(data, "reservePercent")),
      spendLimit: textOf(data, "spendLimit"),
      periodKind: textOf(data, "periodKind"),
    });
    location.hash = `#/b/${created.id}`;
    tab = "overview";
    return;
  }
  if (action === "preview-invite") {
    invite = await call<Invite>("GET", `/invitations/${encodeURIComponent(textOf(data, "code"))}`);
    return;
  }
  if (action === "accept-invite") {
    const code = source.dataset.id ?? "";
    const result = await call<{ businessId: string }>("POST", `/invitations/${encodeURIComponent(code)}/accept`);
    invite = null;
    location.hash = `#/b/${result.businessId}`;
    return;
  }
  if (action === "profile") {
    await call("PATCH", "/me", {
      displayName: textOf(data, "displayName"),
      phone: textOf(data, "phone") || null,
      locale: textOf(data, "locale"),
    });
    infoText = "Профиль сохранён.";
    return;
  }
  if (action === "delete-me") {
    if (!confirm("Удалить учётную запись?")) return;
    await call("DELETE", "/me");
    saveTokens(null);
    location.hash = "#/";
    return;
  }
  if (action === "read") {
    await call("POST", `/notifications/${source.dataset.id}/read`);
    return;
  }
  if (action === "read-all") {
    await call("POST", "/notifications/read-all");
    return;
  }
  if (action === "tab") {
    tab = source.dataset.id ?? "overview";
    return;
  }
  const match = location.hash.match(/^#\/b\/([0-9a-f-]{36})$/i);
  const businessId = match?.[1];
  if (!businessId && action !== "download") throw new ApiError(400, "NOT_FOUND");
  if (action === "invite" && businessId) {
    const result = await call<{ code: string }>("POST", `/businesses/${businessId}/invitations`, {
      email: textOf(data, "email") || undefined,
      role: textOf(data, "role"),
    });
    infoText = `Код приглашения: ${result.code}`;
    return;
  }
  if (action === "contribution" && businessId) {
    await call("POST", `/businesses/${businessId}/contributions`, {
      kind: textOf(data, "kind"),
      amount: textOf(data, "amount"),
      description: textOf(data, "description"),
    });
    return;
  }
  if (action === "confirm-contribution") {
    await call("POST", `/contributions/${source.dataset.id}/confirm`);
    return;
  }
  if (action === "fixed-shares" && businessId) {
    await call("POST", `/businesses/${businessId}/shares`, { shares: sharesFrom(data) });
    return;
  }
  if (action === "recalculate" && businessId) {
    await call("POST", `/businesses/${businessId}/shares/recalculate`);
    return;
  }
  if (action === "accept-shares" && businessId) {
    await call("POST", `/businesses/${businessId}/shares/accept`);
    return;
  }
  if (action === "launch" && businessId) {
    await call("POST", `/businesses/${businessId}/launch`);
    infoText = "Бизнес запущен.";
    return;
  }
  if (action === "transfer" && businessId) {
    await call("POST", `/businesses/${businessId}/founder-transfer`, { membershipId: textOf(data, "membershipId") });
    return;
  }
  if (action === "accept-transfer" && businessId) {
    await call("POST", `/businesses/${businessId}/founder-transfer/accept`);
    return;
  }
  if (action === "ledger" && businessId) {
    await call("POST", `/businesses/${businessId}/ledger`, {
      type: textOf(data, "type"),
      amount: textOf(data, "amount"),
      occurredOn: textOf(data, "occurredOn"),
      category: textOf(data, "category"),
      comment: textOf(data, "comment"),
    });
    return;
  }
  if (action === "vote" && businessId) {
    const subject = textOf(data, "subject");
    const body: Record<string, unknown> = { subject };
    if (subject === "reserve_rate") body.reservePercent = Number(textOf(data, "reservePercent"));
    if (subject === "spend_limit") body.spendLimit = textOf(data, "spendLimit");
    if (subject === "admit_partner" || subject === "observer_appoint") body.email = textOf(data, "email");
    if (subject === "exclude_partner") body.membershipId = textOf(data, "membershipId");
    if (subject === "task_rules" || subject === "period_rules" || subject === "close_business") body.text = textOf(data, "text");
    if (subject === "share_change") body.shares = sharesFrom(data);
    await call("POST", `/businesses/${businessId}/votes`, body);
    return;
  }
  if (action === "ballot") {
    await call("POST", `/votes/${source.dataset.id}/ballots`, { choice: source.dataset.choice });
    return;
  }
  if (action === "calculate" && businessId) {
    await call("POST", `/businesses/${businessId}/periods/calculate`, { early: true });
    return;
  }
  if (action === "confirm-period") {
    await call("POST", `/periods/${source.dataset.id}/confirm`);
    return;
  }
  if (action === "payout-paid") {
    await call("POST", `/payouts/${source.dataset.id}/mark-paid`);
    return;
  }
  if (action === "payout-confirm") {
    await call("POST", `/payouts/${source.dataset.id}/confirm`);
    return;
  }
  if (action === "exit-paid") {
    await call("POST", `/exit-settlements/${source.dataset.id}/mark-paid`);
    return;
  }
  if (action === "exit-confirm") {
    await call("POST", `/exit-settlements/${source.dataset.id}/confirm`);
    return;
  }
  if (action === "create-task" && businessId) {
    const body: Record<string, unknown> = {
      title: textOf(data, "title"),
      description: textOf(data, "description"),
      assigneeId: textOf(data, "assigneeId"),
    };
    if (textOf(data, "dueOn")) body.dueOn = textOf(data, "dueOn");
    if (textOf(data, "cost")) body.cost = textOf(data, "cost");
    await call("POST", `/businesses/${businessId}/tasks`, body);
    return;
  }
  if (action === "task") {
    await call("POST", `/tasks/${source.dataset.id}/status`, { status: source.dataset.status });
    return;
  }
  if (action === "task-contribution") {
    await call("POST", `/tasks/${source.dataset.id}/contribution`, {});
    tab = "votes";
    return;
  }
  if (action === "message" && businessId) {
    await call("POST", `/businesses/${businessId}/messages`, { body: textOf(data, "body") });
    return;
  }
  if (action === "upload" && businessId) {
    await call("POST", `/businesses/${businessId}/files`, data);
    return;
  }
  if (action === "download") {
    await downloadFile(source.dataset.id ?? "", source.dataset.name ?? "file");
    return;
  }
  if (action === "complaint" && businessId) {
    await call("POST", `/businesses/${businessId}/complaints`, {
      targetId: textOf(data, "targetId"),
      reason: textOf(data, "reason"),
    });
    infoText = "Жалоба отправлена администратору.";
  }
}

async function run(action: string, data: FormData, source: HTMLElement): Promise<void> {
  if (busy) return;
  busy = true;
  errorTextShown = "";
  infoText = "";
  try {
    await perform(action, data, source);
    await paint();
  } catch (error) {
    errorTextShown = message(error);
    try {
      await paint();
    } catch (paintError) {
      const root = document.querySelector("#app");
      if (root) root.innerHTML = layout(`<p class="error">${esc(message(paintError))}</p>`);
    }
  } finally {
    busy = false;
  }
}

const root = document.querySelector("#app");
root?.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !form.dataset.action) return;
  event.preventDefault();
  void run(form.dataset.action, new FormData(form), form);
});
root?.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest("button[data-action]");
  if (!(button instanceof HTMLButtonElement) || !button.dataset.action) return;
  void run(button.dataset.action, new FormData(), button);
});
root?.addEventListener("change", (event) => {
  const select = event.target;
  if (!(select instanceof HTMLSelectElement) || select.name !== "subject") return;
  const box = document.querySelector("#vote-fields");
  if (box instanceof HTMLElement) box.dataset.subject = select.value;
});
window.addEventListener("hashchange", () => {
  errorTextShown = "";
  infoText = "";
  void paint().catch((error) => {
    errorTextShown = message(error);
  });
});
void paint();
