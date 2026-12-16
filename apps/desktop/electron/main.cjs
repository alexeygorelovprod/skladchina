const { app, BrowserWindow, Menu, dialog } = require("electron");
const path = require("node:path");
const { startServices } = require("./boot.cjs");

app.setName("Складчина");
app.commandLine.appendSwitch("no-sandbox");

let services = null;
let windowRef = null;

function iconPath() {
  return path.join(__dirname, "..", "icon.png");
}

function loadingHtml() {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
    <html lang="ru"><head><meta charset="utf-8"><title>Складчина</title>
    <style>body{margin:0;height:100vh;display:grid;place-items:center;background:#f3efe6;color:#1c1915;font-family:sans-serif}
    main{text-align:center} h1{margin-bottom:8px}</style></head>
    <body><main><h1>Складчина</h1><p>Подготовка локальной базы. Первый запуск занимает около минуты.</p></main></body></html>`)}`;
}

function openAdmin() {
  const admin = new BrowserWindow({ width: 1100, height: 760, title: "Складчина — администратор", icon: iconPath() });
  admin.loadURL(services.adminUrl);
}

async function openCabinet() {
  windowRef = new BrowserWindow({
    width: 1180,
    height: 800,
    title: "Складчина",
    icon: iconPath(),
    show: true,
  });
  await windowRef.loadURL(loadingHtml());
  try {
    const dataDir = path.join(app.getPath("home"), ".skladchina");
    services = await startServices(dataDir);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {
        label: "Складчина",
        submenu: [
          { label: "Кабинет", click: () => windowRef?.loadURL(services.uiUrl) },
          { label: "Администрирование", click: openAdmin },
          { type: "separator" },
          { label: "Выход", role: "quit" },
        ],
      },
    ]));
    await windowRef.loadURL(services.uiUrl);
  } catch (error) {
    dialog.showErrorBox("Складчина не запустилась", error instanceof Error ? error.message : String(error));
    app.quit();
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (windowRef) {
      if (windowRef.isMinimized()) windowRef.restore();
      windowRef.focus();
    }
  });
  app.whenReady().then(openCabinet);
  app.on("before-quit", () => {
    if (services) void services.stop();
  });
  app.on("window-all-closed", () => app.quit());
}
