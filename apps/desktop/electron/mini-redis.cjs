const net = require("node:net");

// Небольшой Redis только для команд, которые реально шлёт приложение:
// счётчик кодов входа, проверка связи и пульс работника.
function startMiniRedis(port) {
  const store = new Map();

  function read(key) {
    const item = store.get(key);
    if (!item) return null;
    if (item.expiresAt && item.expiresAt <= Date.now()) {
      store.delete(key);
      return null;
    }
    return item.value;
  }

  function write(key, value, ttlSec) {
    store.set(key, {
      value: String(value),
      expiresAt: ttlSec ? Date.now() + Number(ttlSec) * 1000 : null,
    });
  }

  function reply(socket, args) {
    const command = String(args[0] || "").toUpperCase();
    if (command === "PING") return socket.write("+PONG\r\n");
    if (command === "INFO") {
      const body = "redis_version:7.2.0\r\nloading:0\r\n";
      return socket.write(`$${Buffer.byteLength(body)}\r\n${body}\r\n`);
    }
    if (command === "GET") {
      const value = read(args[1]);
      if (value == null) return socket.write("$-1\r\n");
      return socket.write(`$${Buffer.byteLength(value)}\r\n${value}\r\n`);
    }
    if (command === "SET") {
      const ttl = String(args[3] || "").toUpperCase() === "EX" ? args[4] : null;
      write(args[1], args[2] ?? "", ttl);
      return socket.write("+OK\r\n");
    }
    if (command === "INCR") {
      const next = Number(read(args[1]) || "0") + 1;
      const current = store.get(args[1]);
      write(args[1], next, current?.expiresAt ? Math.ceil((current.expiresAt - Date.now()) / 1000) : null);
      return socket.write(`:${next}\r\n`);
    }
    if (command === "EXPIRE") {
      const value = read(args[1]);
      if (value == null) return socket.write(":0\r\n");
      write(args[1], value, args[2]);
      return socket.write(":1\r\n");
    }
    if (command === "DEL") {
      const removed = store.delete(args[1]) ? 1 : 0;
      return socket.write(`:${removed}\r\n`);
    }
    if (command === "AUTH" || command === "SELECT" || command === "CLIENT" || command === "COMMAND") {
      return socket.write("+OK\r\n");
    }
    return socket.write(`-ERR unknown command '${command}'\r\n`);
  }

  function takeCommand(buffer) {
    if (buffer.length < 1 || buffer[0] !== 42) return null;
    const headerEnd = buffer.indexOf("\r\n");
    if (headerEnd < 0) return null;
    const count = Number(buffer.slice(1, headerEnd).toString());
    if (!Number.isInteger(count) || count < 0) return null;
    let offset = headerEnd + 2;
    const args = [];
    for (let index = 0; index < count; index += 1) {
      if (offset >= buffer.length || buffer[offset] !== 36) return null;
      const sizeEnd = buffer.indexOf("\r\n", offset);
      if (sizeEnd < 0) return null;
      const size = Number(buffer.slice(offset + 1, sizeEnd).toString());
      const start = sizeEnd + 2;
      if (buffer.length < start + size + 2) return null;
      args.push(buffer.slice(start, start + size).toString());
      offset = start + size + 2;
    }
    return { args, rest: buffer.subarray(offset) };
  }

  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const parsed = takeCommand(buffer);
        if (!parsed) break;
        buffer = parsed.rest;
        reply(socket, parsed.args);
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

module.exports = { startMiniRedis };
