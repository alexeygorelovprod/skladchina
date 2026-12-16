// Панель администратора: пользователи, бизнесы, жалобы и настройки.
import { call, errorCode, loggedIn, saveTokens, api } from "./api.js";

type UserRow = { id: string; email: string; displayName: string; status: string };
type BusinessRow = { id: string; name: string; status: string; currency: string; isDemo: boolean };
type Complaint = {
  id: string;
  businessId: string;
  businessName: string;
  authorName: string;
  targetName: string;
  reason: string;
  status: string;
  resolution: string | null;
};
type Settings = { supportEmail: string; maintenanceMode: boolean };
type ChatLine = { authorName: string; body: string };
type AuditLine = { action: string; createdAt: string };

const ERRORS: Record<string, string> = {
  OFFLINE: "Сервер не отвечает на порту 4000.",
  ADMIN_BAD_CREDENTIALS: "Неверная почта или пароль.",
  ADMIN_BAD_TOTP: "Неверный одноразовый код.",
  ADMIN_ORIGIN: "Откройте панель с адреса 127.0.0.1:5174.",
  FORBIDDEN: "Чат и журнал доступны только если по бизнесу есть жалоба.",
  NOT_FOUND: "Запись не найдена. Демо-бизнес заморозить нельзя.",
  NOT_ACTIVE: "Бизнес сейчас не в том состоянии.",
  VALIDATION: "Проверьте поля.",
  INTERNAL: "Внутренняя ошибка сервера.",
};

let errorText = "";
let infoText = "";
let hintCode = "";
let guard = "";
let userQuery = "";
let detail = "";
let busy = false;

function userStatus(value: string): string {
  if (value === "active") return "активен";
  if (value === "blocked") return "заблокирован";
  if (value === "deleted") return "удалён";
  return value;
}

function businessStatus(value: string): string {
  if (value === "draft") return "черновик";
  if (value === "active") return "работает";
  if (value === "frozen") return "заморожен";
  if (value === "closed") return "закрыт";
  return value;
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function textOf(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function message(error: unknown): string {
  const code = errorCode(error);
  return ERRORS[code] ?? code;
}

function totp(): string {
  const input = document.querySelector<HTMLInputElement>("#guard");
  return (input?.value || guard).trim();
}

function loginForm(): string {
  return `
    <h1>Вход администратора</h1>
    <p class="note">Одноразовый код обновляется каждые 30 секунд.</p>
    <form data-action="login" class="card">
      <label>Почта<input name="email" type="email" required></label>
      <label>Пароль<input name="password" type="password" required></label>
      <label>Одноразовый код<input name="totp" inputmode="numeric" maxlength="6" value="${esc(hintCode)}" required></label>
      <div class="row">
        <button>Войти</button>
        <button type="button" class="quiet" data-action="hint">Показать код</button>
      </div>
      ${hintCode ? `<p>Текущий код: <b>${esc(hintCode)}</b></p>` : ""}
    </form>
  `;
}

async function dashboard(): Promise<string> {
  const users = await call<UserRow[]>("GET", `/admin/users?q=${encodeURIComponent(userQuery)}`);
  const businesses = await call<BusinessRow[]>("GET", "/admin/businesses");
  const complaints = await call<Complaint[]>("GET", "/admin/complaints");
  const settings = await call<Settings>("GET", "/admin/settings");
  const userRows = users.map((user) => `
    <tr>
      <td>${esc(user.displayName)}<div class="note">${esc(user.email)}</div></td>
      <td>${esc(userStatus(user.status))}</td>
      <td>${user.status === "deleted" ? "" : `<button type="button" class="${user.status === "blocked" ? "quiet" : "warn"}" data-action="block" data-id="${user.id}" data-blocked="${user.status === "blocked" ? "false" : "true"}">${user.status === "blocked" ? "Разблокировать" : "Заблокировать"}</button>`}</td>
    </tr>`).join("");
  const businessRows = businesses.map((business) => `
    <tr>
      <td>${esc(business.name)}${business.isDemo ? ` <span class="note">демо</span>` : ""}</td>
      <td>${esc(businessStatus(business.status))} · ${esc(business.currency)}</td>
      <td>
        ${business.status === "active" && !business.isDemo ? `<button type="button" class="warn" data-action="freeze" data-id="${business.id}" data-frozen="true">Заморозить</button>` : ""}
        ${business.status === "frozen" ? `<button type="button" data-action="freeze" data-id="${business.id}" data-frozen="false">Разморозить</button>` : ""}
        <button type="button" class="quiet" data-action="chat" data-id="${business.id}">Чат</button>
        <button type="button" class="quiet" data-action="audit" data-id="${business.id}">Журнал</button>
      </td>
    </tr>`).join("");
  const complaintRows = complaints.map((item) => `
    <tr>
      <td>${esc(item.businessName)}<div class="note">${esc(item.authorName)} на ${esc(item.targetName)}</div></td>
      <td>${esc(item.reason)}</td>
      <td>${esc(item.status)}${item.resolution ? `<div class="note">${esc(item.resolution)}</div>` : ""}</td>
      <td>${item.status === "resolved" ? "" : `<form data-action="resolve"><input type="hidden" name="id" value="${item.id}"><input name="resolution" placeholder="Решение" required><button>Закрыть</button></form>`}</td>
    </tr>`).join("");
  return `
    <h1>Администрирование</h1>
    <p class="note">Для блокировки и заморозки нужен свежий одноразовый код.</p>
    <label>Код для опасных действий<input id="guard" inputmode="numeric" maxlength="6" value="${esc(guard)}"></label>
    <h2>Пользователи</h2>
    <form data-action="search" class="row">
      <label>Поиск<input name="q" value="${esc(userQuery)}"></label>
      <button>Найти</button>
    </form>
    <table><tr><th>Пользователь</th><th>Статус</th><th></th></tr>${userRows}</table>
    <h2>Бизнесы</h2>
    <table><tr><th>Название</th><th>Состояние</th><th></th></tr>${businessRows}</table>
    ${detail ? `<pre>${esc(detail)}</pre>` : ""}
    <h2>Жалобы</h2>
    ${complaintRows ? `<table><tr><th>Кто</th><th>Текст</th><th>Статус</th><th></th></tr>${complaintRows}</table>` : `<p class="note">Жалоб нет.</p>`}
    <h2>Настройки</h2>
    <form data-action="settings" class="card">
      <label>Почта поддержки<input name="supportEmail" type="email" value="${esc(settings.supportEmail)}" required></label>
      <label><span><input type="checkbox" name="maintenanceMode" ${settings.maintenanceMode ? "checked" : ""}> режим обслуживания</span></label>
      <button>Сохранить</button>
    </form>
  `;
}

function layout(body: string): string {
  return `
    <header>
      <strong>Складчина — администратор</strong>
      <nav>
        <a href="http://127.0.0.1:5173">К кабинету</a>
        ${loggedIn() ? `<button type="button" class="quiet" data-action="logout">Выйти</button>` : ""}
      </nav>
    </header>
    <main>
      ${errorText ? `<p class="error">${esc(errorText)}</p>` : ""}
      ${infoText ? `<p class="note">${esc(infoText)}</p>` : ""}
      ${body}
    </main>
  `;
}

async function paint(): Promise<void> {
  const root = document.querySelector("#app");
  if (!root) return;
  root.innerHTML = layout(loggedIn() ? await dashboard() : loginForm());
}

async function perform(action: string, data: FormData, source: HTMLElement): Promise<void> {
  if (action === "hint") {
    const result = await call<{ code?: string }>("GET", "/admin/dev/hint");
    hintCode = result?.code ?? "";
    infoText = hintCode ? "Код подставлен в форму." : "Код не получен.";
    return;
  }
  if (action === "login") {
    const tokens = await call<{ accessToken: string; refreshToken: string }>("POST", "/admin/auth/login", {
      email: textOf(data, "email"),
      password: textOf(data, "password"),
      totp: textOf(data, "totp"),
    });
    saveTokens(tokens);
    hintCode = "";
    return;
  }
  if (action === "logout") {
    const refreshToken = api.getRefreshToken();
    if (refreshToken) {
      try {
        await api.request("POST", "/admin/auth/logout", { refreshToken });
      } catch {
        /* сессия уже недействительна */
      }
    }
    saveTokens(null);
    detail = "";
    return;
  }
  if (action === "search") {
    userQuery = textOf(data, "q");
    return;
  }
  if (action === "block") {
    await call("POST", `/admin/users/${source.dataset.id}/block`, {
      totp: totp(),
      blocked: source.dataset.blocked === "true",
    });
    infoText = source.dataset.blocked === "true" ? "Пользователь заблокирован." : "Пользователь разблокирован.";
    return;
  }
  if (action === "freeze") {
    await call("POST", `/admin/businesses/${source.dataset.id}/freeze`, {
      totp: totp(),
      frozen: source.dataset.frozen === "true",
    });
    infoText = source.dataset.frozen === "true" ? "Бизнес заморожен." : "Бизнес разморожен.";
    return;
  }
  if (action === "chat") {
    const rows = await call<ChatLine[]>("GET", `/admin/businesses/${source.dataset.id}/chat`);
    detail = rows.map((row) => `${row.authorName}: ${row.body}`).join("\n") || "Сообщений нет.";
    return;
  }
  if (action === "audit") {
    const rows = await call<AuditLine[]>("GET", `/admin/businesses/${source.dataset.id}/audit`);
    detail = rows.map((row) => `${row.createdAt} ${row.action}`).join("\n") || "Журнал пуст.";
    return;
  }
  if (action === "resolve") {
    await call("POST", `/admin/complaints/${textOf(data, "id")}/resolve`, { resolution: textOf(data, "resolution") });
    infoText = "Жалоба закрыта.";
    return;
  }
  if (action === "settings") {
    await call("PATCH", "/admin/settings", {
      supportEmail: textOf(data, "supportEmail"),
      maintenanceMode: data.get("maintenanceMode") === "on",
    });
    infoText = "Настройки сохранены.";
  }
}

async function run(action: string, data: FormData, source: HTMLElement): Promise<void> {
  if (busy) return;
  busy = true;
  errorText = "";
  infoText = "";
  try {
    await perform(action, data, source);
    await paint();
  } catch (error) {
    errorText = message(error);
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
  if (button.type === "submit") return;
  void run(button.dataset.action, new FormData(), button);
});
root?.addEventListener("input", (event) => {
  const input = event.target;
  if (input instanceof HTMLInputElement && input.id === "guard") guard = input.value;
});
void paint();
