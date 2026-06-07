#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * arduino-app-lab-mcp-micropy
 * Agentic HTTP/MCP bridge for Arduino Lab for MicroPython using micropython.js.
 *
 * Uses the same micropython.js serial library that Arduino Lab for MicroPython
 * (the Electron IDE) uses internally — direct serial REPL, no mpremote required.
 *
 * Supported boards: any MicroPython board over serial (UNO R4 WiFi/Minima with
 * MicroPython firmware, Nano RP2040, Portenta, Pico, ESP32, etc.)
 */
require("dotenv").config();
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");

const MicroPythonBoard = require("micropython.js");

const SERVICE = "arduino-app-lab-mcp-micropy";
const PORT = Number(process.env.PORT || 3096);
const DEFAULT_DEVICE = process.env.APPLAB_DEVICE || "auto";
const WORKSPACE = path.resolve(process.env.APPLAB_WORKSPACE || "./workspace");
const RUN_TIMEOUT_MS = Number(process.env.APPLAB_RUN_TIMEOUT_MS || 30000);
const EXEC_TIMEOUT_MS = Number(process.env.APPLAB_EXEC_TIMEOUT_MS || 10000);
const LOG_REQUESTS = String(process.env.LOG_REQUESTS || "").trim() === "1";

const ACTIONS = [
  "list_boards",
  "connect",
  "disconnect",
  "run",
  "exec",
  "eval",
  "stop",
  "reset",
  "upload",
  "save_file",
  "download",
  "ls",
  "rm",
  "mkdir",
  "rmdir",
  "rename",
  "file_exists",
];

// ─── Board pool ───────────────────────────────────────────────────────────────
// One MicroPythonBoard instance per port. Keeps connection alive between calls.

const boards = new Map(); // port → MicroPythonBoard instance

function getBoard(port) {
  if (!boards.has(port)) {
    const b = new MicroPythonBoard();
    b.chunk_size = 192;
    b.chunk_sleep = 200;
    boards.set(port, b);
  }
  return boards.get(port);
}

async function withBoard(port, fn, timeoutMs = EXEC_TIMEOUT_MS) {
  const board = getBoard(port);
  // Ensure connected
  if (!board.serial || !board.serial.isOpen) {
    await board.open(port);
  }
  return Promise.race([
    fn(board),
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("timed out")), timeoutMs)
    ),
  ]);
}

async function resolvePort(requested) {
  const d = String(requested || DEFAULT_DEVICE || "auto").trim();
  if (d !== "auto") return d;
  // Auto-detect: pick first port with vendorId (same as serial.js loadPorts filter)
  const tmp = new MicroPythonBoard();
  const ports = await tmp.list_ports();
  const found = ports.find((p) => p.vendorId && p.productId);
  if (!found) throw new Error("No MicroPython board detected. Connect a board or set APPLAB_DEVICE.");
  return found.path;
}

// ─── Express ─────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json({ limit: "4mb" }));

if (LOG_REQUESTS) {
  app.use((req, _res, next) => {
    console.log(`[${SERVICE}] ${req.method} ${req.path}`);
    next();
  });
}

function ok(res, action, data = {}) {
  res.json({ ok: true, requestId: crypto.randomUUID(), action, service: SERVICE, ...data });
}
function fail(res, code, action, message) {
  res.status(code).json({ ok: false, action, service: SERVICE, error: message });
}

/** Resolve and validate workspace-relative file path. */
function resolveWorkspace(file) {
  if (!file) throw new Error("file path is required");
  const resolved = path.resolve(WORKSPACE, String(file));
  if (!resolved.startsWith(WORKSPACE + path.sep) && resolved !== WORKSPACE) {
    throw new Error(`file path must be inside workspace: ${WORKSPACE}`);
  }
  return resolved;
}

// ─── /health ─────────────────────────────────────────────────────────────────

app.get("/health", async (_req, res) => {
  try {
    const tmp = new MicroPythonBoard();
    const ports = await tmp.list_ports();
    const mpPorts = ports.filter((p) => p.vendorId && p.productId);
    res.json({
      status: "ok",
      service: SERVICE,
      serialport: "ok",
      micropythonJs: "ok",
      defaultDevice: DEFAULT_DEVICE,
      workspace: WORKSPACE,
      detectedBoards: mpPorts.length,
      boards: mpPorts.map((p) => ({ port: p.path, vid: p.vendorId, pid: p.productId, manufacturer: p.manufacturer })),
      connectedPorts: Array.from(boards.entries())
        .filter(([, b]) => b.serial?.isOpen)
        .map(([p]) => p),
      actions: ACTIONS.length,
    });
  } catch (err) {
    res.status(503).json({ status: "degraded", service: SERVICE, error: err.message });
  }
});

// ─── /actions ────────────────────────────────────────────────────────────────

app.get("/actions", (_req, res) => {
  res.json({ service: SERVICE, actions: ACTIONS });
});

// ─── list_boards ─────────────────────────────────────────────────────────────

app.get("/boards", async (_req, res) => {
  try {
    const tmp = new MicroPythonBoard();
    const ports = await tmp.list_ports();
    const filtered = ports.filter((p) => p.vendorId && p.productId);
    ok(res, "list_boards", {
      boards: filtered.map((p) => ({
        port: p.path,
        vid: p.vendorId ? `0x${p.vendorId}` : null,
        pid: p.productId ? `0x${p.productId}` : null,
        manufacturer: p.manufacturer || null,
        serialNumber: p.serialNumber || null,
        connected: boards.has(p.path) && boards.get(p.path).serial?.isOpen,
      })),
    });
  } catch (err) {
    fail(res, 500, "list_boards", err.message || String(err));
  }
});

// ─── connect ─────────────────────────────────────────────────────────────────

app.post("/connect", async (req, res) => {
  try {
    const port = await resolvePort(req.body?.device);
    const board = getBoard(port);
    if (board.serial?.isOpen) return ok(res, "connect", { port, already: true });
    await board.open(port);
    ok(res, "connect", { port });
  } catch (err) {
    fail(res, 500, "connect", err.message || String(err));
  }
});

// ─── disconnect ──────────────────────────────────────────────────────────────

app.post("/disconnect", async (req, res) => {
  try {
    const port = await resolvePort(req.body?.device);
    const board = boards.get(port);
    if (!board || !board.serial?.isOpen) return ok(res, "disconnect", { port, already: true });
    await board.close();
    ok(res, "disconnect", { port });
  } catch (err) {
    fail(res, 500, "disconnect", err.message || String(err));
  }
});

// ─── run ─────────────────────────────────────────────────────────────────────
// Execute a Python code string on the board (run in REPL).

app.post("/run", async (req, res) => {
  try {
    const code = req.body?.code;
    const file = req.body?.file; // alternative: run a workspace file
    let codeToRun = code;

    if (!codeToRun && file) {
      const localFile = resolveWorkspace(file);
      if (!fs.existsSync(localFile)) return fail(res, 400, "run", `file not found: ${file}`);
      codeToRun = fs.readFileSync(localFile, "utf8");
    }
    if (!codeToRun) return fail(res, 400, "run", "code or file is required");

    const port = await resolvePort(req.body?.device);
    const output = await withBoard(port, (b) => b.run(codeToRun), RUN_TIMEOUT_MS);
    ok(res, "run", { output: output?.[1] ?? output ?? "", port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "run", err.message || String(err));
  }
});

// ─── exec ─────────────────────────────────────────────────────────────────────
// Execute a file directly from the board filesystem or workspace path.

app.post("/exec", async (req, res) => {
  try {
    const file = req.body?.file;
    if (!file) return fail(res, 400, "exec", "file is required (local workspace path or board path)");
    const port = await resolvePort(req.body?.device);

    // If it looks like a local file, execfile from workspace
    const localFile = resolveWorkspace(file);
    if (fs.existsSync(localFile)) {
      const output = await withBoard(port, (b) => b.execfile(localFile), RUN_TIMEOUT_MS);
      return ok(res, "exec", { output: output?.[1] ?? output ?? "", file, port });
    }
    // Otherwise treat as board-side file path — read then run
    const content = await withBoard(port, (b) => b.fs_cat(file), EXEC_TIMEOUT_MS);
    const output = await withBoard(port, (b) => b.run(content), RUN_TIMEOUT_MS);
    ok(res, "exec", { output: output?.[1] ?? output ?? "", file, port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "exec", err.message || String(err));
  }
});

// ─── eval ─────────────────────────────────────────────────────────────────────

app.post("/eval", async (req, res) => {
  try {
    const expression = req.body?.expression;
    if (!expression) return fail(res, 400, "eval", "expression is required");
    const port = await resolvePort(req.body?.device);
    const result = await withBoard(port, (b) => b.eval(String(expression)), EXEC_TIMEOUT_MS);
    ok(res, "eval", { result: result?.toString().trim() ?? "", port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "eval", err.message || String(err));
  }
});

// ─── stop ─────────────────────────────────────────────────────────────────────
// Keyboard interrupt (Ctrl+C) — stops running code.

app.post("/stop", async (req, res) => {
  try {
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.stop(), 5000);
    ok(res, "stop", { port });
  } catch (err) {
    fail(res, 400, "stop", err.message || String(err));
  }
});

// ─── reset ────────────────────────────────────────────────────────────────────

app.post("/reset", async (req, res) => {
  try {
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.reset(), 8000);
    ok(res, "reset", { port });
  } catch (err) {
    fail(res, 400, "reset", err.message || String(err));
  }
});

// ─── upload ───────────────────────────────────────────────────────────────────
// Copy a file from workspace to the board.

app.post("/upload", async (req, res) => {
  try {
    const localFile = resolveWorkspace(req.body?.file);
    if (!fs.existsSync(localFile)) return fail(res, 400, "upload", `file not found: ${req.body?.file}`);
    const remoteDest = String(req.body?.dest || path.basename(localFile));
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.fs_put(localFile, remoteDest), RUN_TIMEOUT_MS);
    ok(res, "upload", { file: path.relative(WORKSPACE, localFile), dest: remoteDest, port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "upload", err.message || String(err));
  }
});

// ─── save_file ────────────────────────────────────────────────────────────────
// Write string content directly to a file on the board.

app.post("/save_file", async (req, res) => {
  try {
    const dest = req.body?.dest;
    const content = req.body?.content;
    if (!dest) return fail(res, 400, "save_file", "dest (board path) is required");
    if (content == null) return fail(res, 400, "save_file", "content is required");
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.fs_save(String(content), String(dest)), RUN_TIMEOUT_MS);
    ok(res, "save_file", { dest, port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "save_file", err.message || String(err));
  }
});

// ─── download ─────────────────────────────────────────────────────────────────
// Read a file from the board into workspace.

app.post("/download", async (req, res) => {
  try {
    const remoteFile = String(req.body?.file || "");
    if (!remoteFile) return fail(res, 400, "download", "file (board path) is required");
    const port = await resolvePort(req.body?.device);
    const content = await withBoard(port, (b) => b.fs_cat_binary(remoteFile), RUN_TIMEOUT_MS);
    const localDest = resolveWorkspace(req.body?.dest || path.basename(remoteFile));
    fs.mkdirSync(path.dirname(localDest), { recursive: true });
    fs.writeFileSync(localDest, Buffer.from(content));
    ok(res, "download", { file: remoteFile, dest: path.relative(WORKSPACE, localDest), port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "download", err.message || String(err));
  }
});

// ─── ls ───────────────────────────────────────────────────────────────────────

app.get("/ls", async (req, res) => {
  try {
    const dir = String(req.query?.dir || "/");
    const port = await resolvePort(req.query?.device);
    const files = await withBoard(port, (b) => b.fs_ils(dir), EXEC_TIMEOUT_MS);
    ok(res, "ls", { dir, files: files || [], port });
  } catch (err) {
    const code = err.message === "timed out" ? 504 : 400;
    fail(res, code, "ls", err.message || String(err));
  }
});

// ─── rm ───────────────────────────────────────────────────────────────────────

app.delete("/rm", async (req, res) => {
  try {
    const file = String(req.body?.file || "");
    if (!file) return fail(res, 400, "rm", "file (board path) is required");
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.fs_rm(file), EXEC_TIMEOUT_MS);
    ok(res, "rm", { file, port });
  } catch (err) {
    fail(res, 400, "rm", err.message || String(err));
  }
});

// ─── mkdir ────────────────────────────────────────────────────────────────────

app.post("/mkdir", async (req, res) => {
  try {
    const dir = String(req.body?.dir || "");
    if (!dir) return fail(res, 400, "mkdir", "dir is required");
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.fs_mkdir(dir), EXEC_TIMEOUT_MS);
    ok(res, "mkdir", { dir, port });
  } catch (err) {
    fail(res, 400, "mkdir", err.message || String(err));
  }
});

// ─── rmdir ────────────────────────────────────────────────────────────────────

app.delete("/rmdir", async (req, res) => {
  try {
    const dir = String(req.body?.dir || "");
    if (!dir) return fail(res, 400, "rmdir", "dir is required");
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.fs_rmdir(dir), EXEC_TIMEOUT_MS);
    ok(res, "rmdir", { dir, port });
  } catch (err) {
    fail(res, 400, "rmdir", err.message || String(err));
  }
});

// ─── rename ───────────────────────────────────────────────────────────────────

app.post("/rename", async (req, res) => {
  try {
    const oldName = String(req.body?.from || "");
    const newName = String(req.body?.to || "");
    if (!oldName || !newName) return fail(res, 400, "rename", "from and to are required");
    const port = await resolvePort(req.body?.device);
    await withBoard(port, (b) => b.fs_rename(oldName, newName), EXEC_TIMEOUT_MS);
    ok(res, "rename", { from: oldName, to: newName, port });
  } catch (err) {
    fail(res, 400, "rename", err.message || String(err));
  }
});

// ─── file_exists ─────────────────────────────────────────────────────────────

app.get("/file_exists", async (req, res) => {
  try {
    const file = String(req.query?.file || "");
    if (!file) return fail(res, 400, "file_exists", "file is required");
    const port = await resolvePort(req.query?.device);
    const exists = await withBoard(port, (b) => b.fs_exists(file), EXEC_TIMEOUT_MS);
    ok(res, "file_exists", { file, exists: !!exists, port });
  } catch (err) {
    fail(res, 400, "file_exists", err.message || String(err));
  }
});

// ─── main ─────────────────────────────────────────────────────────────────────

async function main() {
  if (!fs.existsSync(WORKSPACE)) {
    fs.mkdirSync(WORKSPACE, { recursive: true });
    console.log(`[${SERVICE}] created workspace: ${WORKSPACE}`);
  }

  // Soft-check: list available boards
  try {
    const tmp = new MicroPythonBoard();
    const ports = await tmp.list_ports();
    const found = ports.filter((p) => p.vendorId && p.productId);
    console.log(`[${SERVICE}] serialport OK — detected ${found.length} board(s): ${found.map((p) => p.path).join(", ") || "none"}`);
  } catch (err) {
    console.warn(`[${SERVICE}] WARNING: serialport error: ${err.message}`);
  }

  app.listen(PORT, () => {
    console.log(`[${SERVICE}] listening on :${PORT}`);
    console.log(`[${SERVICE}] device=${DEFAULT_DEVICE} workspace=${WORKSPACE}`);
    console.log(`[${SERVICE}] actions: ${ACTIONS.join(", ")}`);
  });
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err?.stack || err?.message || String(err));
    process.exit(1);
  });
}

module.exports = { app, SERVICE, ACTIONS };
