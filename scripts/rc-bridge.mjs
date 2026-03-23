#!/usr/bin/env node
import { promises as fs, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import path from "node:path";
import process from "node:process";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Same loadEnv as bot.mjs
function loadEnv() {
  try {
    const lines = readFileSync(resolve(__dirname, "../.env"), "utf-8").split("\n");
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const key = t.slice(0, eq).trim();
      let val = t.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {}
}
loadEnv();

const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || "/root/projects";
const PROJECT_ROOT = resolve(__dirname, "..");
const DATA_ROOT = resolve(process.env.DATA_ROOT || path.join(PROJECT_ROOT, "local_data"));
const RC_INBOX_FILE = resolve(process.env.RC_INBOX_FILE || path.join(DATA_ROOT, "rc-inbox.json"));
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_API_BASE_URL = String(process.env.TELEGRAM_API_BASE_URL || "https://api.telegram.org").replace(/\/+$/, "");
const TELEGRAM_MAX_TEXT = 4000;
const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
const POLL_INTERVAL_MS = 5000;
const COMMAND_TIMEOUT_MS = 120_000;
const MAX_ITEMS = 50;

function log(msg) { console.log(`[${new Date().toISOString()}] [rc-bridge] ${msg}`); }
function stripAnsi(str) { return str.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ""); }

// ── Telegram ──

async function callTelegram(method, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  let response;
  try {
    response = await fetch(`${TELEGRAM_API_BASE_URL}/bot${TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload || {}),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);
    if (error?.name === "AbortError") throw new Error(`Telegram ${method} timed out`);
    throw error;
  }
  clearTimeout(timeout);
  const body = await response.json();
  if (!response.ok || !body?.ok) throw new Error(body?.description || `Telegram ${method} failed`);
  return body.result;
}

function splitText(text) {
  const t = String(text || "").trim() || "(empty)";
  if (t.length <= TELEGRAM_MAX_TEXT) return [t];
  const out = [];
  let i = 0;
  while (i < t.length) {
    const end = Math.min(i + TELEGRAM_MAX_TEXT, t.length);
    out.push(t.slice(i, end));
    i = end;
  }
  return out;
}

async function sendMessage(chatId, text) {
  const chunks = splitText(text);
  for (const chunk of chunks) {
    await callTelegram("sendMessage", { chat_id: chatId, text: chunk, disable_web_page_preview: true });
  }
}

// ── Inbox I/O ──

async function loadInbox() {
  try { return JSON.parse(await fs.readFile(RC_INBOX_FILE, "utf8")); }
  catch { return []; }
}

async function saveInbox(items) {
  await fs.writeFile(RC_INBOX_FILE, JSON.stringify(items, null, 2), "utf8");
}

// ── Execute command via claude CLI ──

function executeCommand(item) {
  return new Promise((resolve) => {
    const args = [
      "-p",
      "--model", "claude-sonnet-4-6",
      "--dangerously-skip-permissions",
      "--output-format", "text",
      item.command,
    ];

    const proc = spawn(CLAUDE_BIN, args, {
      cwd: WORKSPACE_ROOT,
      env: { ...process.env, HOME: process.env.HOME || "/root" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "", stderr = "";
    proc.stdout.on("data", (d) => { stdout += d.toString(); });
    proc.stderr.on("data", (d) => { stderr += d.toString(); });

    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve({ ok: false, output: "Command timed out (2 min)" });
    }, COMMAND_TIMEOUT_MS);

    proc.on("close", (code) => {
      clearTimeout(timer);
      const output = stripAnsi(stdout || stderr).trim();
      resolve({ ok: code === 0, output: output || `(exit code ${code})` });
    });

    proc.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, output: `Spawn error: ${err.message}` });
    });
  });
}

// ── Poll loop ──

let running = false;

async function tick() {
  if (running) return;
  running = true;
  try {
    const inbox = await loadInbox();
    const pending = inbox.find(i => i.status === "pending");
    if (!pending) return;

    pending.status = "running";
    pending.startedAt = new Date().toISOString();
    await saveInbox(inbox);

    log(`Executing: ${pending.command.slice(0, 80)}`);
    await sendMessage(pending.chatId, `RC executing: ${pending.command.slice(0, 80)}...`);

    const result = await executeCommand(pending);

    pending.status = result.ok ? "done" : "failed";
    pending.completedAt = new Date().toISOString();
    pending.result = result.output;

    // Prune to last MAX_ITEMS
    const pruned = inbox.length > MAX_ITEMS ? inbox.slice(-MAX_ITEMS) : inbox;
    await saveInbox(pruned);

    const emoji = result.ok ? "OK" : "FAILED";
    const header = `[RC ${emoji}] ${pending.command.slice(0, 60)}`;
    await sendMessage(pending.chatId, `${header}\n\n${result.output || "(no output)"}`);
    log(`Done: ${pending.id} → ${pending.status}`);
  } finally {
    running = false;
  }
}

// ── Entry ──

if (!TELEGRAM_BOT_TOKEN) {
  console.error("Missing TELEGRAM_BOT_TOKEN");
  process.exit(1);
}

log(`Started. poll=${POLL_INTERVAL_MS}ms workspace=${WORKSPACE_ROOT} inbox=${RC_INBOX_FILE}`);
setInterval(async () => {
  try { await tick(); }
  catch (err) { log(`Tick error: ${err.message}`); }
}, POLL_INTERVAL_MS);
