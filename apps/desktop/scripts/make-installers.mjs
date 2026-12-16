import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, "..");
const repo = path.resolve(desktopDir, "..", "..");
const require = createRequire(path.join(repo, "package.json"));
const cache = path.join(process.env.HOME, ".cache", "skladchina-pack");
const work = path.join(process.env.HOME, "skladchina-build");
const releaseDir = path.join(repo, "release");
const electronVersion = "33.4.11";
const target = process.argv[2] || "all";

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} → ${code}`))));
  });
}

async function download(url, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  if (await exists(dest)) return;
  const temp = `${dest}.part`;
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`Не скачалось ${url}: ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(temp));
  await fs.rename(temp, dest);
}

async function copyUnixText(src, dest) {
  const text = await fs.readFile(src, "utf8");
  await fs.writeFile(dest, text.replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

function packageDir(name) {
  const direct = path.join(repo, "node_modules", name);
  try {
    require("node:fs").accessSync(path.join(direct, "package.json"));
    return direct;
  } catch {
    return path.dirname(require.resolve(`${name}/package.json`));
  }
}

async function copyPackage(name, destModules, seen = new Set()) {
  if (seen.has(name)) return;
  seen.add(name);
  const source = packageDir(name);
  const target = path.join(destModules, name);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(source, target, { recursive: true, dereference: true });
  const meta = JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"));
  for (const dependency of Object.keys(meta.dependencies || {})) {
    await copyPackage(dependency, destModules, seen);
  }
}

async function writeIcons(dir) {
  const python = `
import struct, zlib, pathlib
size = 256
r, g, b = 15, 107, 76
rows = []
for y in range(size):
    row = bytearray([0])
    for x in range(size):
        dx, dy = x - 128, y - 128
        inside = dx * dx + dy * dy < 92 * 92
        row += bytes((244, 236, 214) if inside else (r, g, b))
    rows.append(bytes(row))
raw = b"".join(rows)
def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
png = b"\\x89PNG\\r\\n\\x1a\\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
out = pathlib.Path(${JSON.stringify(dir)})
out.mkdir(parents=True, exist_ok=True)
(out / "icon.png").write_bytes(png)
entry = struct.pack("<BBBBHHII", 0, 0, 0, 0, 1, 32, len(png), 22)
(out / "icon.ico").write_bytes(struct.pack("<HHH", 0, 1, 1) + entry + png)
`;
  await run("python3", ["-c", python]);
}

async function buildUi() {
  const vite = path.join(repo, "node_modules/vite/bin/vite.js");
  await run(process.execPath, [vite, "build"], { cwd: path.join(repo, "apps/desktop") });
  await run(process.execPath, [vite, "build"], { cwd: path.join(repo, "apps/admin") });
}

async function generateSchema() {
  await fs.mkdir(path.join(desktopDir, "electron"), { recursive: true });
  const output = path.join(desktopDir, "electron", "schema.sql");
  await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(repo, "node_modules/prisma/build/index.js"), "migrate", "diff", "--from-empty", "--to-schema-datamodel", "packages/db/prisma/schema.prisma", "--script"],
      { cwd: repo, env: process.env },
    );
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => process.stderr.write(chunk));
    child.on("exit", async (code) => {
      if (code !== 0) {
        reject(new Error("prisma migrate diff не собрал схему"));
        return;
      }
      await fs.writeFile(output, Buffer.concat(chunks));
      resolve();
    });
  });
}

async function bundleServers(serverDir) {
  const esbuild = require("esbuild");
  await fs.mkdir(serverDir, { recursive: true });
  const common = {
    bundle: true,
    platform: "node",
    format: "esm",
    external: ["@prisma/client"],
    logLevel: "warning",
    banner: {
      js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
    },
  };
  await esbuild.build({ ...common, entryPoints: [path.join(repo, "apps/api/src/index.ts")], outfile: path.join(serverDir, "api.mjs") });
  await esbuild.build({ ...common, entryPoints: [path.join(repo, "apps/worker/src/index.ts")], outfile: path.join(serverDir, "worker.mjs") });
  await esbuild.build({ ...common, entryPoints: [path.join(repo, "packages/db/src/seed.ts")], outfile: path.join(serverDir, "seed.mjs") });
  await esbuild.build({
    bundle: true,
    platform: "node",
    format: "cjs",
    entryPoints: [path.join(desktopDir, "electron/boot.cjs")],
    outfile: path.join(serverDir, "boot.cjs"),
    external: ["embedded-postgres", "@embedded-postgres/linux-x64", "@embedded-postgres/windows-x64"],
    logLevel: "warning",
  });
}

async function ensureWindowsPostgres() {
  const dest = path.join(cache, "windows-postgres");
  const marker = path.join(dest, "package.json");
  if (await exists(marker)) return dest;
  await fs.mkdir(cache, { recursive: true });
  const npm = process.env.npm_execpath || path.join(path.dirname(process.execPath), "npm");
  await run(process.execPath, [npm, "pack", "@embedded-postgres/windows-x64@17.5.0-beta.15"], { cwd: cache });
  const files = await fs.readdir(cache);
  const tarball = files.find((name) => name.startsWith("embedded-postgres-windows-x64") && name.endsWith(".tgz"));
  if (!tarball) throw new Error("Не найден архив Windows-сборки PostgreSQL");
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(dest, { recursive: true });
  await run("tar", ["-xzf", path.join(cache, tarball), "-C", dest, "--strip-components=1"]);
  const hydrate = path.join(dest, "scripts", "hydrate-symlinks.js");
  if (await exists(hydrate)) await run("node", [hydrate], { cwd: dest });
  return dest;
}

async function electronZip(platformName) {
  const name = `electron-v${electronVersion}-${platformName}.zip`;
  const dest = path.join(cache, name);
  await download(`https://github.com/electron/electron/releases/download/v${electronVersion}/${name}`, dest);
  return dest;
}

async function extractZip(zip, dest) {
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(dest, { recursive: true });
  await run("python3", ["-c", `import zipfile; zipfile.ZipFile(${JSON.stringify(zip)}).extractall(${JSON.stringify(dest)})`]);
}

async function assemble(kind) {
  const stage = path.join(work, kind);
  await fs.rm(stage, { recursive: true, force: true });
  const root = path.join(stage, "payload");
  const appDir = path.join(root, "resources", "app");
  await fs.mkdir(appDir, { recursive: true });
  const zip = await electronZip(kind === "linux" ? "linux-x64" : "win32-x64");
  await extractZip(zip, root);
  await fs.rm(path.join(root, "resources", "default_app.asar"), { force: true });

  await writeIcons(appDir);
  await fs.copyFile(path.join(appDir, "icon.png"), path.join(root, "icon.png"));
  await fs.copyFile(path.join(appDir, "icon.ico"), path.join(root, "icon.ico"));
  await copyUnixText(path.join(desktopDir, "packaging/skladchina.desktop"), path.join(root, "skladchina.desktop"));
  await fs.mkdir(path.join(appDir, "ui"), { recursive: true });
  await fs.mkdir(path.join(appDir, "electron"), { recursive: true });
  await fs.mkdir(path.join(appDir, "server"), { recursive: true });
  await fs.cp(path.join(desktopDir, "dist"), path.join(appDir, "ui/desktop"), { recursive: true });
  await fs.cp(path.join(repo, "apps/admin/dist"), path.join(appDir, "ui/admin"), { recursive: true });
  await fs.cp(path.join(desktopDir, "electron/main.cjs"), path.join(appDir, "electron/main.cjs"));
  await fs.cp(path.join(desktopDir, "electron/ports.cjs"), path.join(appDir, "electron/ports.cjs"));
  await fs.cp(path.join(desktopDir, "electron/schema.sql"), path.join(appDir, "server/schema.sql"));
  await fs.cp(path.join(repo, "packages/db/sql/append-only.sql"), path.join(appDir, "server/append-only.sql"));

  const bundled = path.join(work, "server");
  await fs.cp(path.join(bundled, "api.mjs"), path.join(appDir, "server/api.mjs"));
  await fs.cp(path.join(bundled, "worker.mjs"), path.join(appDir, "server/worker.mjs"));
  await fs.cp(path.join(bundled, "seed.mjs"), path.join(appDir, "server/seed.mjs"));
  await fs.cp(path.join(bundled, "boot.cjs"), path.join(appDir, "electron/boot.cjs"));

  const modules = path.join(appDir, "node_modules");
  await copyPackage("embedded-postgres", modules);
  if (kind === "linux") await copyPackage("@embedded-postgres/linux-x64", modules);
  else {
    const windowsPg = await ensureWindowsPostgres();
    await fs.mkdir(path.join(modules, "@embedded-postgres"), { recursive: true });
    await fs.cp(windowsPg, path.join(modules, "@embedded-postgres/windows-x64"), { recursive: true, dereference: true });
  }
  await copyPackage("@prisma/client", modules);
  await fs.cp(path.join(repo, "node_modules/.prisma"), path.join(modules, ".prisma"), { recursive: true, dereference: true });
  await fs.writeFile(path.join(appDir, "package.json"), JSON.stringify({
    name: "skladchina",
    version: "1.0.0",
    private: true,
    main: "electron/main.cjs",
  }, null, 2));

  if (kind === "linux") {
    await fs.rename(path.join(root, "electron"), path.join(root, "skladchina"));
    await fs.chmod(path.join(root, "skladchina"), 0o755);
  } else {
    await fs.rename(path.join(root, "electron.exe"), path.join(root, "Skladchina.exe"));
  }
  return root;
}

async function buildDeb(payload) {
  const tree = path.join(work, "deb-tree");
  await fs.rm(tree, { recursive: true, force: true });
  const opt = path.join(tree, "opt/skladchina");
  await fs.cp(payload, opt, { recursive: true, dereference: true });
  const controlDir = path.join(work, "DEBIAN");
  await fs.rm(controlDir, { recursive: true, force: true });
  await fs.mkdir(controlDir, { recursive: true });
  const size = await directorySize(opt);
  const control = `Package: skladchina
Version: 1.0.0
Section: misc
Priority: optional
Architecture: amd64
Installed-Size: ${Math.ceil(size / 1024)}
Maintainer: Skladchina <skladchina@localhost>
Depends: debconf
Description: Складчина — учёт совместного бизнеса
 Кабинет партнёров со встроенными базой и сервером.
 После установки программа запускается с ярлыка.
`;
  await fs.writeFile(path.join(controlDir, "control"), control);
  for (const name of ["config", "postinst", "postrm", "templates"]) {
    await copyUnixText(path.join(desktopDir, "packaging", name), path.join(controlDir, name));
    if (name !== "templates") await fs.chmod(path.join(controlDir, name), 0o755);
  }
  const dataTar = path.join(work, "data.tar.gz");
  const controlTar = path.join(work, "control.tar.gz");
  await run("tar", ["--owner=0", "--group=0", "-czf", dataTar, "-C", tree, "opt"]);
  await run("tar", ["--owner=0", "--group=0", "-czf", controlTar, "-C", controlDir, "control", "config", "postinst", "postrm", "templates"]);
  const binary = path.join(work, "debian-binary");
  await fs.writeFile(binary, "2.0\n");
  await fs.mkdir(releaseDir, { recursive: true });
  const out = path.join(releaseDir, "skladchina_1.0.0_amd64.deb");
  await fs.rm(out, { force: true });
  await run("ar", ["rcD", out, binary, controlTar, dataTar]);
  return out;
}

async function directorySize(dir) {
  let total = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await directorySize(full);
    else total += (await fs.stat(full)).size;
  }
  return total;
}

async function ensureMakensis() {
  const bin = path.join(cache, "nsis/usr/bin/makensis");
  if (await exists(bin)) return bin;
  await fs.mkdir(path.join(cache, "nsis-debs"), { recursive: true });
  await run("apt-get", ["download", "nsis", "nsis-common"], { cwd: path.join(cache, "nsis-debs") });
  const debs = (await fs.readdir(path.join(cache, "nsis-debs"))).filter((name) => name.endsWith(".deb"));
  await fs.mkdir(path.join(cache, "nsis"), { recursive: true });
  for (const deb of debs) {
    await run("dpkg-deb", ["-x", path.join(cache, "nsis-debs", deb), path.join(cache, "nsis")]);
  }
  return bin;
}

async function buildExe(payload) {
  const makensis = await ensureMakensis();
  const nsisHome = path.join(cache, "nsis/usr/share/nsis");
  const outDir = path.join(work, "nsis-out");
  await fs.mkdir(outDir, { recursive: true });
  await fs.mkdir(releaseDir, { recursive: true });
  const out = path.join(releaseDir, "Skladchina-Setup.exe");
  await fs.rm(out, { force: true });
  await run(makensis, [`-DSTAGE=${payload}`, `-DOUT=${out}`, path.join(desktopDir, "packaging/installer.nsi")], {
    cwd: outDir,
    env: { ...process.env, NSISDIR: nsisHome },
  });
  return out;
}

async function main() {
  if (!["linux", "win", "all"].includes(target)) throw new Error("Укажите linux, win или all");
  process.env.PATH = `${path.dirname(process.execPath)}:${process.env.PATH || "/usr/bin:/bin"}`;
  await fs.mkdir(cache, { recursive: true });
  await fs.mkdir(work, { recursive: true });
  console.log("обновляю движки Prisma");
  await run(process.execPath, [path.join(repo, "node_modules/prisma/build/index.js"), "generate", "--schema", "packages/db/prisma/schema.prisma"], { cwd: repo });
  console.log("собираю схему и интерфейс");
  await generateSchema();
  await buildUi();
  console.log("собираю сервер");
  await bundleServers(path.join(work, "server"));
  const results = [];
  if (target === "linux" || target === "all") {
    console.log("собираю Linux-клиент");
    const payload = await assemble("linux");
    results.push(await buildDeb(payload));
  }
  if (target === "win" || target === "all") {
    console.log("собираю Windows-клиент");
    const payload = await assemble("win");
    results.push(await buildExe(payload));
  }
  console.log(results.join("\n"));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
