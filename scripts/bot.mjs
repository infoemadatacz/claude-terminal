#!/usr/bin/env node
import { promises as fs, readFileSync } from "node:fs";
import { exec as execCb, spawn } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import http from "node:http";
import Anthropic from "@anthropic-ai/sdk";

const __dirname = dirname(fileURLToPath(import.meta.url));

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

const execAsync = promisify(execCb);

function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT || "/Users/jankluz/Projects";
const PROJECT_ROOT = resolve(__dirname, "..");
const DATA_ROOT = resolve(process.env.DATA_ROOT || path.join(PROJECT_ROOT, "local_data"));
const STATE_FILE = resolve(process.env.STATE_FILE || path.join(DATA_ROOT, "state.json"));
const LOCK_FILE = resolve(process.env.LOCK_FILE || path.join(DATA_ROOT, "bot.lock"));
const USERS_FILE = resolve(process.env.USERS_FILE || path.join(DATA_ROOT, "users.json"));
const HISTORY_DIR = resolve(process.env.HISTORY_DIR || path.join(DATA_ROOT, "history"));
const HISTORY_SUMMARY_DIR = resolve(process.env.HISTORY_SUMMARY_DIR || path.join(DATA_ROOT, "history_summaries"));
const CHAT_MODE_FILE = resolve(process.env.CHAT_MODE_FILE || path.join(DATA_ROOT, "chat-modes.json"));
const TODOS_FILE = resolve(process.env.TODOS_FILE || path.join(DATA_ROOT, "todos.json"));
const TRANSCRIPTS_DIR = resolve(process.env.TRANSCRIPTS_DIR || path.join(WORKSPACE_ROOT, "know-how-vault", "meetings"));
const GCAL_CALENDARS_FILE = resolve(process.env.GCAL_CALENDARS_FILE || path.join(DATA_ROOT, "gcal-calendars.json"));
const GCAL_SA_FILE = resolve(process.env.GCAL_SA_FILE || path.join(DATA_ROOT, "gcal-service-account.json"));
const REMINDER_DATE_FILE = resolve(process.env.REMINDER_DATE_FILE || path.join(DATA_ROOT, "last-reminder-date.txt"));
const BACKUP_DIR = resolve(process.env.BACKUP_DIR || path.join(DATA_ROOT, "backups"));
const CAL_SYNC_STATE_FILE = resolve(process.env.CAL_SYNC_STATE_FILE || path.join(DATA_ROOT, "cal-sync-state.json"));
const MEETING_STATE_FILE = resolve(process.env.MEETING_STATE_FILE || path.join(DATA_ROOT, "meeting-state.json"));
const EVENTS_DIR = resolve(process.env.EVENTS_DIR || path.join(WORKSPACE_ROOT, "know-how-vault", "events"));

const TELEGRAM_MAX_TEXT = toPositiveInt(process.env.TELEGRAM_MAX_TEXT, 4000);
const TELEGRAM_API_BASE_URL = String(process.env.TELEGRAM_API_BASE_URL || "https://api.telegram.org").replace(/\/+$/, "");
const TELEGRAM_LOCAL_MODE = String(process.env.TELEGRAM_LOCAL_MODE || "false").toLowerCase() === "true";
const TELEGRAM_DOWNLOAD_LIMIT_MB = toPositiveInt(process.env.TELEGRAM_DOWNLOAD_LIMIT_MB, 20);
const TELEGRAM_DOWNLOAD_LIMIT_BYTES = TELEGRAM_DOWNLOAD_LIMIT_MB * 1024 * 1024;
const DEFAULT_MAX_TOOL_ITERATIONS = toPositiveInt(process.env.MAX_TOOL_ITERATIONS, 16);
const DEEP_MAX_TOOL_ITERATIONS = toPositiveInt(process.env.DEEP_MAX_TOOL_ITERATIONS, 40);
const FAST_MAX_TOKENS = toPositiveInt(process.env.CLAUDE_MAX_TOKENS_FAST, 1800);
const DEEP_MAX_TOKENS = toPositiveInt(process.env.CLAUDE_MAX_TOKENS_DEEP, 8096);
const TOOL_RESULT_CHAR_LIMIT = toPositiveInt(process.env.TOOL_RESULT_CHAR_LIMIT, 6000);
const HISTORY_MAX_MESSAGES = toPositiveInt(process.env.HISTORY_MAX_MESSAGES, 80);
const HISTORY_RECENT_MESSAGES = toPositiveInt(process.env.HISTORY_RECENT_MESSAGES, 24);
const HISTORY_MAX_INPUT_CHARS = toPositiveInt(process.env.HISTORY_MAX_INPUT_CHARS, 65000);
const ENABLE_MODEL_FALLBACKS = String(process.env.ENABLE_MODEL_FALLBACKS || "true").toLowerCase() !== "false";
const FALLBACK_CLAUDE_MODEL = resolveModel(String(process.env.FALLBACK_CLAUDE_MODEL || "haiku").trim());
const ENABLE_GEMINI_TEXT_FALLBACK = String(process.env.ENABLE_GEMINI_TEXT_FALLBACK || "true").toLowerCase() !== "false";
const GEMINI_TEXT_MODEL = String(process.env.GEMINI_TEXT_MODEL || "gemini-2.5-flash").trim();
const DEFAULT_AGENT_MODE = String(process.env.DEFAULT_AGENT_MODE || "fast").toLowerCase() === "deep" ? "deep" : "fast";

// Admin chat_id — receives access requests, can use admin commands
const ADMIN_CHAT_ID = String(process.env.ADMIN_CHAT_ID || "7127256027");

// Role presets — folder paths relative to WORKSPACE_ROOT
// ema_team: full access to these folders + bash
// general: per-user folders, .md write only, no bash
const ROLE_PRESETS = {
  admin: { folders: null, can_bash: true, write_all: true },
  ema_team: {
    folders: [
      "ai-certification-authority",
      "ema-ai-metodicky-chatbot",
      "ema-platform",
      "know-how-vault/docs",
      "know-how-vault/events",
      "know-how-vault/archive",
      "know-how-vault/go-to-market",
      "know-how-vault/pitch",
      "know-how-vault/product",
      "know-how-vault/strategy",
    ],
    can_bash: true,
    write_all: true,
  },
  general: { folders: null, can_bash: false, write_all: false },
};

const activeChats = new Map();
const pendingOnboarding = new Map(); // chat_id string → { name?: string }
const imageAwaitingPrompt = new Map(); // chat_id string → true
const pendingMeetingTranscript = new Map(); // chatIdStr → { fileId, mimeType, fileName, stage }
let sentCalAlerts = new Set(); // track sent 30-min alerts
const pendingMeetingPrep = new Map(); // chatIdStr → { eventId, stage, prepContent, folderPath }
const rcModeActive = new Map(); // chatIdStr → boolean (RC mode on/off)
const RC_INBOX_FILE = resolve(process.env.RC_INBOX_FILE || path.join(DATA_ROOT, "rc-inbox.json"));
let usersCache = {};
let chatModesCache = {};

// ─── Tool definitions ─────────────────────────────────────────────────────────

const ALL_TOOLS = [
  {
    name: "bash",
    description: `Run a bash command. Working directory is ${WORKSPACE_ROOT}. Use for file operations, git, running scripts, etc.`,
    input_schema: {
      type: "object",
      properties: {
        command: { type: "string", description: "Bash command to run" },
        cwd: { type: "string", description: `Optional working directory (must be inside ${WORKSPACE_ROOT})` },
      },
      required: ["command"],
    },
  },
  {
    name: "read_file",
    description: `Read a file. Path can be absolute or relative to ${WORKSPACE_ROOT}.`,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
      },
      required: ["path"],
    },
  },
  {
    name: "write_file",
    description: `Write or create a file inside your allowed folders.`,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "list_dir",
    description: `List directory contents. Path can be absolute or relative to ${WORKSPACE_ROOT}. Call with no path to see your accessible folders.`,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
      },
      required: [],
    },
  },
  {
    name: "gemini_research",
    description: "Search the web using Gemini with Google Search grounding. Use for up-to-date facts, news, statistics.",
    input_schema: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          items: { type: "string" },
          description: "List of 1–5 specific research questions.",
        },
      },
      required: ["questions"],
    },
  },
  {
    name: "send_file",
    description: "Send a file from allowed folders to the user's Telegram chat. Use when user asks to download or receive a file.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path (absolute or relative to workspace)" },
        caption: { type: "string", description: "Optional caption" },
      },
      required: ["path"],
    },
  },
  {
    name: "create_calendar_event",
    description: "Create an event in the user's Google Calendar. Convert natural language times to ISO 8601. Default timezone: Europe/Prague. Default duration: 1 hour if end not specified.",
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "Event title" },
        start: { type: "string", description: "Start datetime ISO 8601, e.g. 2026-02-25T10:00:00" },
        end: { type: "string", description: "End datetime ISO 8601, e.g. 2026-02-25T11:00:00" },
        description: { type: "string", description: "Optional notes or agenda" },
      },
      required: ["summary", "start", "end"],
    },
  },
  {
    name: "get_todos",
    description: "Get current user's todo tasks. Use this when user asks about tasks, priorities, or progress.",
    input_schema: {
      type: "object",
      properties: {
        include_done: { type: "boolean", description: "Include completed tasks (default false)." },
      },
      required: [],
    },
  },
  {
    name: "add_todo",
    description: "Add a new todo task for the current user. Use when user asks to add, create, remember, or save a task/todo/úkol.",
    input_schema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Task description" },
        due: { type: "string", description: "Optional due date (YYYY-MM-DD)" },
      },
      required: ["text"],
    },
  },
  {
    name: "complete_todo",
    description: "Mark a todo task as done. Use when user says a task is finished/done/completed.",
    input_schema: {
      type: "object",
      properties: {
        task_id: { type: "number", description: "ID of the task to mark as done" },
      },
      required: ["task_id"],
    },
  },
  {
    name: "delete_todo",
    description: "Delete a todo task. Use when user wants to remove/delete a task.",
    input_schema: {
      type: "object",
      properties: {
        task_id: { type: "number", description: "ID of the task to delete" },
      },
      required: ["task_id"],
    },
  },
  {
    name: "get_calendar_events",
    description: "Get current user's Google Calendar events for today, tomorrow, or next event.",
    input_schema: {
      type: "object",
      properties: {
        when: { type: "string", description: "One of: today, tomorrow, next." },
      },
      required: ["when"],
    },
  },
];

const GENERAL_TOOLS = ALL_TOOLS.filter(t => t.name !== "bash");
const CALENDAR_TOOL_NAMES = ["create_calendar_event", "get_calendar_events"];

async function getToolsForUser(user, chatId) {
  const base = user.role === "general" ? GENERAL_TOOLS : ALL_TOOLS;
  const hasCalendar = chatId ? !!(await getUserCalendarId(String(chatId)).catch(() => null)) : false;
  if (hasCalendar) return base;
  return base.filter(t => !CALENDAR_TOOL_NAMES.includes(t.name));
}

function getSystemPrompt(user, mode = "fast", historySummary = "", hasCalendar = false) {
  const fastMode = mode !== "deep";
  const speedInstructions = fastMode
    ? "Telegram fast mode: keep answers brief (max ~6 lines), prioritize direct execution, avoid long explanations unless explicitly requested."
    : "Deep mode: provide fuller detail and analysis when needed.";
  const styleInstructions = "Use plain text, no markdown formatting symbols.";
  const todoInstructions = "If user asks for TODO context, always use get_todos before answering. Never claim you checked something unless a tool_result is available. When user wants to add a task, use add_todo tool directly. When user wants to complete a task, use complete_todo. When user wants to delete a task, use delete_todo.";
  const calendarInstructions = hasCalendar
    ? " For calendar events, use get_calendar_events and create_calendar_event when the user genuinely wants to check or create calendar events."
    : "";
  const productivityInstructions = todoInstructions + calendarInstructions;
  const summaryInstructions = historySummary
    ? `Conversation memory summary:\n${historySummary}`
    : "";

  if (user.role === "admin") {
    return [speedInstructions, styleInstructions, productivityInstructions, summaryInstructions].filter(Boolean).join("\n\n");
  }

  if (user.role === "ema_team") {
    return (
      `You are an AI assistant for the EMA AI development team. ` +
      `Your accessible folders: ${ROLE_PRESETS.ema_team.folders.join(", ")}. ` +
      `You can run bash commands and edit all file types within these folders. ` +
      `Refuse any request to access folders outside your list.\n\n` +
      `${speedInstructions}\n\n${styleInstructions}\n\n${productivityInstructions}${summaryInstructions ? `\n\n${summaryInstructions}` : ""}`
    );
  }

  if (user.role === "general") {
    const folderList = user.allowed_folders?.length
      ? user.allowed_folders.join(", ")
      : "no folders assigned";
    return (
      `You are an AI assistant. Your accessible folders: ${folderList}. ` +
      `You can read files and edit .md (markdown) files only. ` +
      `You cannot run bash commands. ` +
      `Refuse any request to access files outside your assigned folders or to edit non-.md files.\n\n` +
      `${speedInstructions}\n\n${styleInstructions}\n\n${productivityInstructions}${summaryInstructions ? `\n\n${summaryInstructions}` : ""}`
    );
  }

  return [speedInstructions, styleInstructions, summaryInstructions].filter(Boolean).join("\n\n");
}

// ─── Access control ───────────────────────────────────────────────────────────

function getEffectiveFolders(user) {
  if (user.role === "admin") return null; // null = all
  if (user.role === "ema_team") return ROLE_PRESETS.ema_team.folders.map(f => path.resolve(WORKSPACE_ROOT, f));
  return (user.allowed_folders || []).map(f => path.resolve(WORKSPACE_ROOT, f));
}

function canAccessPath(user, resolvedPath, operation = "read") {
  if (user.role === "admin") return { ok: true };

  const folders = getEffectiveFolders(user);
  const allowed = folders.some(ap =>
    resolvedPath === ap || resolvedPath.startsWith(ap + path.sep)
  );

  if (!allowed) {
    const rel = resolvedPath.startsWith(WORKSPACE_ROOT + path.sep)
      ? resolvedPath.slice(WORKSPACE_ROOT.length + 1)
      : resolvedPath;
    return { ok: false, reason: `Access denied: '${rel}' is not in your allowed folders.` };
  }

  if (operation === "write" && user.role === "general") {
    if (!resolvedPath.endsWith(".md")) {
      return { ok: false, reason: "You can only write .md (markdown) files." };
    }
  }

  return { ok: true };
}

// ─── User storage ─────────────────────────────────────────────────────────────

async function loadUsers() {
  try {
    usersCache = JSON.parse(await fs.readFile(USERS_FILE, "utf8"));
  } catch {
    usersCache = {};
  }

  // Always ensure admin exists
  if (!usersCache[ADMIN_CHAT_ID]) {
    usersCache[ADMIN_CHAT_ID] = {
      chat_id: ADMIN_CHAT_ID,
      name: "Admin",
      role: "admin",
      allowed_folders: [],
      status: "approved",
      added_at: new Date().toISOString(),
    };
    await saveUsers();
  }
}

async function saveUsers() {
  await backupDataFile(USERS_FILE, "users");
  await fs.mkdir(path.dirname(USERS_FILE), { recursive: true });
  await fs.writeFile(USERS_FILE, JSON.stringify(usersCache, null, 2), "utf8");
}

function getUser(chatId) {
  return usersCache[String(chatId)] || null;
}

async function loadChatModes() {
  try {
    chatModesCache = JSON.parse(await fs.readFile(CHAT_MODE_FILE, "utf8"));
  } catch {
    chatModesCache = {};
  }
}

async function saveChatModes() {
  await backupDataFile(CHAT_MODE_FILE, "chat-modes");
  await fs.mkdir(path.dirname(CHAT_MODE_FILE), { recursive: true });
  await fs.writeFile(CHAT_MODE_FILE, JSON.stringify(chatModesCache, null, 2), "utf8");
}

function getChatMode(chatId) {
  const mode = String(chatModesCache[String(chatId)] || DEFAULT_AGENT_MODE).toLowerCase();
  return mode === "deep" ? "deep" : "fast";
}

async function setChatMode(chatId, mode) {
  chatModesCache[String(chatId)] = mode === "deep" ? "deep" : "fast";
  await saveChatModes();
}

// ─── Chat history (persisted to disk per chat_id) ─────────────────────────────

async function loadHistory(chatId) {
  const file = path.join(HISTORY_DIR, `${chatId}.json`);
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(m => m && (m.role === "user" || m.role === "assistant"))
      .map(m => ({ role: m.role, content: asTextContent(m.content) }))
      .filter(m => typeof m.content === "string" && m.content.trim().length > 0);
  } catch {
    return [];
  }
}

async function saveHistory(chatId, history) {
  await fs.mkdir(HISTORY_DIR, { recursive: true });
  const normalized = history
    .filter(m => m && (m.role === "user" || m.role === "assistant"))
    .map(m => ({ role: m.role, content: asTextContent(m.content) }))
    .filter(m => typeof m.content === "string" && m.content.trim().length > 0);
  await fs.writeFile(
    path.join(HISTORY_DIR, `${chatId}.json`),
    JSON.stringify(normalized),
    "utf8"
  );
}

async function clearHistory(chatId) {
  await fs.unlink(path.join(HISTORY_DIR, `${chatId}.json`)).catch(() => {});
  await fs.unlink(path.join(HISTORY_SUMMARY_DIR, `${chatId}.txt`)).catch(() => {});
}

async function loadHistorySummary(chatId) {
  try {
    return (await fs.readFile(path.join(HISTORY_SUMMARY_DIR, `${chatId}.txt`), "utf8")).trim();
  } catch {
    return "";
  }
}

async function saveHistorySummary(chatId, text) {
  await fs.mkdir(HISTORY_SUMMARY_DIR, { recursive: true });
  await fs.writeFile(path.join(HISTORY_SUMMARY_DIR, `${chatId}.txt`), String(text || "").trim(), "utf8");
}

function fitHistoryToBudget(history, maxChars = HISTORY_MAX_INPUT_CHARS) {
  if (!Array.isArray(history) || history.length === 0) return [];
  const out = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const item = history[i];
    const text = asTextContent(item.content);
    if (!text || !text.trim()) continue;
    const cost = text.length + 40;
    if (out.length > 0 && used + cost > maxChars) break;
    out.unshift({ role: item.role, content: text });
    used += cost;
  }
  return out;
}

async function maybeSummarizeHistory(config, chatId, history, mode) {
  if (history.length <= HISTORY_MAX_MESSAGES) return history;
  const keep = Math.min(HISTORY_RECENT_MESSAGES, history.length);
  const older = history.slice(0, history.length - keep);
  const recent = history.slice(history.length - keep);
  const existingSummary = await loadHistorySummary(chatId);
  const addition = await summarizeMessages(config, older, existingSummary, mode);
  const merged = [existingSummary, addition].filter(Boolean).join("\n\n").slice(-16000);
  await saveHistorySummary(chatId, merged);
  return recent;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const once = args.includes("--once");

  const token = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const apiKey = String(process.env.ANTHROPIC_API_KEY || "").trim();
  const claudeModel = resolveModel(String(process.env.CLAUDE_MODEL || "sonnet").trim());
  const pollTimeoutSec = 50;
  const httpTimeoutMs = 20000;

  if (!token) throw new Error("Missing TELEGRAM_BOT_TOKEN in .env");
  if (!apiKey) throw new Error("Missing ANTHROPIC_API_KEY in .env");

  const anthropic = new Anthropic({ apiKey });
  await fs.mkdir(DATA_ROOT, { recursive: true });
  await loadUsers();
  await loadChatModes();

  const healthPort = parseInt(process.env.HEALTH_PORT || "3000");
  const startedAt = new Date().toISOString();
  http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", uptime: process.uptime(), started: startedAt }));
  }).listen(healthPort, "0.0.0.0", () => log(`Health endpoint: http://0.0.0.0:${healthPort}/`));

  const release = await acquireLock(LOCK_FILE);
  let state = await loadState(STATE_FILE);
  const config = { token, anthropic, claudeModel, pollTimeoutSec, httpTimeoutMs };

  try {
    await checkRuntimePrereqs();
    await callTelegram(token, "getMe", {}, httpTimeoutMs);
    log(`Bot started. model=${claudeModel} fallback=${FALLBACK_CLAUDE_MODEL} mode=${DEFAULT_AGENT_MODE} workspace=${WORKSPACE_ROOT} data_root=${DATA_ROOT} admin=${ADMIN_CHAT_ID} telegram_base=${TELEGRAM_API_BASE_URL} local_mode=${TELEGRAM_LOCAL_MODE}`);
    startScheduler(config);

    if (once) {
      state = await runPollCycle(config, state);
      await saveState(STATE_FILE, state);
      return;
    }

    while (true) {
      state = await runPollCycle(config, state);
      await saveState(STATE_FILE, state);
    }
  } finally {
    await release();
  }
}

async function runPollCycle(config, state) {
  const updates = await callTelegram(config.token, "getUpdates", {
    offset: state.last_update_id + 1,
    timeout: config.pollTimeoutSec,
    limit: 20,
    allowed_updates: ["message", "callback_query"],
  }, config.httpTimeoutMs + config.pollTimeoutSec * 1000);

  if (!Array.isArray(updates) || updates.length === 0) return state;

  let next = { ...state };
  const firstUpdateId = Number(updates[0]?.update_id);
  if (Number.isFinite(firstUpdateId) && firstUpdateId < next.last_update_id) {
    log(`Telegram update_id reset detected: state=${next.last_update_id} first=${firstUpdateId}. Resyncing offset.`);
    next.last_update_id = firstUpdateId - 1;
  }

  for (const update of updates) {
    const updateId = Number(update.update_id);
    if (!Number.isFinite(updateId)) continue;
    next.last_update_id = Math.max(next.last_update_id, updateId);
    await saveState(STATE_FILE, next);
    try {
      if (update.message?.chat?.id) {
        await handleMessage(config, update.message);
      } else if (update.callback_query) {
        await handleCallbackQuery(config, update.callback_query);
      }
    } catch (error) {
      log(`Update handling failed update_id=${updateId}: ${String(error?.message || error)}`);
    }
  }
  return next;
}

// ─── Message handling ─────────────────────────────────────────────────────────

async function handleMessage(config, message) {
  const chatId = message.chat.id;
  const chatIdStr = String(chatId);
  let text = String(message.text || message.caption || "").trim();
  const messageId = Number(message.message_id || 0);
  const messageMeta = `${message.voice ? " [voice]" : ""}${message.audio ? " [audio]" : ""}${message.document ? " [document]" : ""}`;
  log(`Message chat_id=${chatId} message_id=${messageId}${messageMeta}`);

  const user = getUser(chatId);

  // ── Unknown user → onboarding ──
  if (!user) {
    const ob = pendingOnboarding.get(chatIdStr);

    if (!ob) {
      pendingOnboarding.set(chatIdStr, {});
      await sendMessage(config.token, chatId,
        "Ahoj! Tento bot je privátní. Pro přístup potřebuji tvé jméno.\n\nJak se jmenuješ?",
        config.httpTimeoutMs);
      return;
    }

    if (!ob.name) {
      const name = text || "(no name)";
      pendingOnboarding.delete(chatIdStr);

      usersCache[chatIdStr] = {
        chat_id: chatIdStr,
        name,
        role: "general",
        allowed_folders: [],
        status: "pending",
        added_at: new Date().toISOString(),
      };
      await saveUsers();

      await callTelegram(config.token, "sendMessage", {
        chat_id: ADMIN_CHAT_ID,
        text: `🔔 Žádost o přístup\nJméno: ${name}\nChat ID: ${chatIdStr}`,
        reply_markup: {
          inline_keyboard: [[
            { text: "✅ EMA tým", callback_data: `approve:${chatIdStr}:ema_team` },
            { text: "✅ General", callback_data: `approve:${chatIdStr}:general` },
            { text: "❌ Zamítnout", callback_data: `deny:${chatIdStr}` },
          ]],
        },
      }, config.httpTimeoutMs).catch(() => {});
      await sendMessage(config.token, chatId,
        `Díky, ${name}! Žádost odeslána adminovi. Počkej prosím na schválení.`,
        config.httpTimeoutMs);
      return;
    }

    return;
  }

  // ── Pending ──
  if (user.status === "pending") {
    await sendMessage(config.token, chatId, "Tvá žádost čeká na schválení adminem.", config.httpTimeoutMs);
    return;
  }

  // ── Denied ──
  if (user.status === "denied") return;

  // ── Meeting prep: awaiting context (text or voice) ──
  if (pendingMeetingPrep.has(chatIdStr) && pendingMeetingPrep.get(chatIdStr).stage === "awaiting_context") {
    const prepState = pendingMeetingPrep.get(chatIdStr);
    const eventId = prepState.eventId;
    let contextText = text;

    // Handle voice message — transcribe first
    if (!contextText && message.voice) {
      const geminiKey = process.env.GEMINI_API_KEY;
      if (geminiKey) {
        try {
          await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "typing" }, config.httpTimeoutMs).catch(() => {});
          contextText = await transcribeVoice(config.token, message.voice.file_id, geminiKey);
        } catch (err) {
          log(`Voice transcription for meeting context failed: ${err?.message}`);
        }
      }
    }

    if (contextText) {
      // Save context to meeting state
      const meetingState = await loadMeetingState();
      const mtg = meetingState[eventId];
      if (mtg) {
        mtg.userContext = contextText;
        mtg.prepStatus = "context_provided";
        await saveMeetingState(meetingState);

        pendingMeetingPrep.delete(chatIdStr);

        // If event is today → generate prep immediately
        if (isEventToday(mtg.startTime)) {
          await sendMessage(config.token, chatId, `Kontext uložen. Schůzka je dnes — generuji přípravu hned...`, config.httpTimeoutMs);
          await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "typing" }, config.httpTimeoutMs).catch(() => {});
          await generateAndSendMeetingPrep(config, chatIdStr, eventId);
        } else {
          const startDate = new Date(mtg.startTime).toLocaleDateString("cs-CZ", { timeZone: process.env.TIMEZONE || "Europe/Prague" });
          await sendMessage(config.token, chatId,
            `Kontext uložen. Přípravu vygeneruji a pošlu ráno v 7:00 dne schůzky (${startDate}).`,
            config.httpTimeoutMs);
        }
      }
      return;
    }
    // If no text and no voice, just ignore (user might have sent a photo etc.)
  }

  // ── Meeting prep: editing mode ──
  if (pendingMeetingPrep.has(chatIdStr) && pendingMeetingPrep.get(chatIdStr).stage === "editing" && text) {
    const prepState = pendingMeetingPrep.get(chatIdStr);
    const eventId = prepState.eventId;
    try {
      await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "typing" }, config.httpTimeoutMs).catch(() => {});
      const meetingState = await loadMeetingState();
      const mtg = meetingState[eventId];
      const currentPrep = mtg?.prepDocPath ? await fs.readFile(mtg.prepDocPath, "utf8").catch(() => "") : "";
      const editPrompt = `Tady je aktuální příprava na schůzku:\n\n${currentPrep}\n\nUživatel chce následující úpravu: ${text}\n\nVrať kompletní upravenou přípravu ve stejném markdown formátu.`;
      const u = getUser(chatIdStr);
      const updatedPrep = await askClaude(config, chatId, editPrompt, u);
      if (updatedPrep && mtg?.prepDocPath) {
        await fs.writeFile(mtg.prepDocPath, updatedPrep, "utf8");
        const preview = updatedPrep.length > 3500 ? updatedPrep.slice(0, 3500) + "\n\n..." : updatedPrep;
        await sendMessage(config.token, chatId, `Příprava aktualizována:\n\n${preview}`, config.httpTimeoutMs);
        await callTelegram(config.token, "sendMessage", {
          chat_id: chatId,
          text: "Co dál?",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "Poslat emailem", callback_data: `mtgprep:email:${eventId}` },
                { text: "Přidat do kalendáře", callback_data: `mtgprep:addcal:${eventId}` },
              ],
              [
                { text: "Další úprava", callback_data: `mtgprep:edit:${eventId}` },
                { text: "Hotovo — distribuovat", callback_data: `mtgprep:confirm:${eventId}` },
              ],
            ],
          },
        }, config.httpTimeoutMs);
        prepState.stage = "reviewed";
      }
    } catch (err) {
      await sendMessage(config.token, chatId, `Chyba úpravy: ${err?.message || err}`, config.httpTimeoutMs);
    }
    return;
  }

  // ── Meeting transcript: awaiting speaker names ──
  if (pendingMeetingTranscript.has(chatIdStr)) {
    const mtState = pendingMeetingTranscript.get(chatIdStr);
    if (mtState.stage === "awaiting_speakers" && text) {
      mtState.stage = "processing";
      void processMeetingTranscript(config, chatIdStr, mtState, text);
      return;
    }
  }

  // ── Audio file (document/audio) → meeting transcription ──
  const audioAttachment = !text ? getAudioAttachment(message) : null;
  if (audioAttachment) {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      await sendMessage(config.token, chatId, "GEMINI_API_KEY not set — přepis nedostupný.", config.httpTimeoutMs);
      return;
    }
    log(`Meeting transcript request chat_id=${chatId} kind=${audioAttachment.kind} mime=${audioAttachment.mimeType} name=${audioAttachment.fileName}`);
    if (
      isTelegramCloudApi() &&
      Number.isFinite(audioAttachment.fileSize) &&
      audioAttachment.fileSize > TELEGRAM_DOWNLOAD_LIMIT_BYTES
    ) {
      await sendMessage(
        config.token,
        chatId,
        `Soubor je příliš velký pro Telegram cloud API (${formatMb(audioAttachment.fileSize)} MB, limit ${TELEGRAM_DOWNLOAD_LIMIT_MB} MB).\n\nPro velké soubory nastav Local Bot API server (TELEGRAM_API_BASE_URL + TELEGRAM_LOCAL_MODE=true).`,
        config.httpTimeoutMs
      );
      return;
    }
    pendingMeetingTranscript.set(chatIdStr, {
      fileId: audioAttachment.fileId,
      mimeType: audioAttachment.mimeType,
      fileName: audioAttachment.fileName,
      fileSize: audioAttachment.fileSize,
      stage: "awaiting_action",
      matchedEventId: null,
    });

    // Try to find matching calendar events for this audio
    const recentEvents = await findMatchingCalendarEvent(chatIdStr).catch(() => []);
    let keyboard;
    if (recentEvents.length > 0) {
      const tz = process.env.TIMEZONE || "Europe/Prague";
      keyboard = [
        ...recentEvents.slice(0, 3).map(e => [{
          text: `${e.summary} (${new Date(e.start?.dateTime || e.start?.date).toLocaleTimeString("cs-CZ", { timeZone: tz, hour: "2-digit", minute: "2-digit" })})`,
          callback_data: `transcribe:event:${chatIdStr}:${e.id}`,
        }]),
        [
          { text: "Bez přiřazení (auto)", callback_data: `transcribe:auto:${chatIdStr}` },
          { text: "Pojmenovat mluvčí", callback_data: `transcribe:name:${chatIdStr}` },
          { text: "Zrušit", callback_data: `transcribe:cancel:${chatIdStr}` },
        ],
      ];
    } else {
      keyboard = [[
        { text: "Ano, pojmenuju", callback_data: `transcribe:name:${chatIdStr}` },
        { text: "Automaticky", callback_data: `transcribe:auto:${chatIdStr}` },
        { text: "Zrušit", callback_data: `transcribe:cancel:${chatIdStr}` },
      ]];
    }

    await callTelegram(config.token, "sendMessage", {
      chat_id: chatId,
      text: recentEvents.length > 0
        ? "Přepsat meeting? Přiřaď k schůzce nebo vyber manuální režim:"
        : "Přepsat meeting? Chceš pojmenovat mluvčí?",
      reply_markup: { inline_keyboard: keyboard },
    }, config.httpTimeoutMs);
    return;
  }

  // ── Voice transcription ──
  if (!text && message.voice) {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      await sendMessage(config.token, chatId, "GEMINI_API_KEY not set — voice unavailable.", config.httpTimeoutMs);
      return;
    }
    await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "typing" }, config.httpTimeoutMs).catch(() => {});
    try {
      text = await transcribeVoice(config.token, message.voice.file_id, geminiKey);
      if (!text) throw new Error("empty transcript");
      await sendMessage(config.token, chatId, `🎤 _${text}_`, config.httpTimeoutMs);
    } catch (err) {
      if (isTelegramCloudFileTooBigError(err?.message || err)) {
        await sendMessage(
          config.token,
          chatId,
          `Voice transcription failed: soubor je příliš velký pro Telegram cloud API limit (${TELEGRAM_DOWNLOAD_LIMIT_MB} MB).`,
          config.httpTimeoutMs
        );
        return;
      }
      await sendMessage(config.token, chatId, `Voice transcription failed: ${err.message}`, config.httpTimeoutMs);
      return;
    }
  }

  if (!text) {
    await sendMessage(config.token, chatId, "Send a text or voice message.", config.httpTimeoutMs);
    return;
  }

  const cmdParts = text.split(/\s+/);
  const command = text.startsWith("/") ? cmdParts[0].split("@")[0].toLowerCase() : "";
  const args = cmdParts.slice(1);

  // ── Admin-only commands ──
  if (user.role === "admin") {
    if (command === "/users") {
      const list = Object.values(usersCache)
        .map(u => {
          const folders = u.role === "general" && u.allowed_folders?.length
            ? ` [${u.allowed_folders.join(", ")}]` : "";
          return `• ${u.name} (${u.chat_id}) — ${u.role} [${u.status}]${folders}`;
        })
        .join("\n");
      await sendMessage(config.token, chatId, `Uživatelé:\n${list || "(žádní)"}`, config.httpTimeoutMs);
      return;
    }

    if (command === "/approve") {
      const [targetId, role, ...folders] = args;
      if (!targetId || !role) {
        await sendMessage(config.token, chatId,
          "Použití: /approve <chat_id> <role> [folders...]\nRole: admin | ema_team | general",
          config.httpTimeoutMs);
        return;
      }
      if (!["admin", "ema_team", "general"].includes(role)) {
        await sendMessage(config.token, chatId, `Neznámá role: ${role}`, config.httpTimeoutMs);
        return;
      }
      const target = usersCache[targetId];
      if (!target) {
        await sendMessage(config.token, chatId, `Uživatel ${targetId} neexistuje.`, config.httpTimeoutMs);
        return;
      }
      target.role = role;
      target.status = "approved";
      if (role === "general" && folders.length > 0) target.allowed_folders = folders;
      await saveUsers();

      const fInfo = role === "general" && target.allowed_folders?.length
        ? `\nSložky: ${target.allowed_folders.join(", ")}` : "";
      await sendMessage(config.token, chatId, `✅ ${target.name} (${targetId}) schválen jako ${role}.${fInfo}`, config.httpTimeoutMs);
      await sendMessage(config.token, Number(targetId),
        `✅ Přístup schválen! Role: ${role}.${fInfo}\n\nNapiš mi cokoliv nebo /help.`,
        config.httpTimeoutMs).catch(() => {});
      return;
    }

    if (command === "/deny") {
      const [targetId] = args;
      if (!targetId) {
        await sendMessage(config.token, chatId, "Použití: /deny <chat_id>", config.httpTimeoutMs);
        return;
      }
      const target = usersCache[targetId];
      if (!target) {
        await sendMessage(config.token, chatId, `Uživatel ${targetId} neexistuje.`, config.httpTimeoutMs);
        return;
      }
      target.status = "denied";
      await saveUsers();
      await sendMessage(config.token, chatId, `❌ ${target.name} (${targetId}) zamítnut.`, config.httpTimeoutMs);
      return;
    }

    if (command === "/revoke") {
      const [targetId] = args;
      if (!targetId || targetId === ADMIN_CHAT_ID) {
        await sendMessage(config.token, chatId, "Nelze odvolat admina nebo chybí chat_id.", config.httpTimeoutMs);
        return;
      }
      const target = usersCache[targetId];
      if (!target) {
        await sendMessage(config.token, chatId, `Uživatel ${targetId} neexistuje.`, config.httpTimeoutMs);
        return;
      }
      const name = target.name;
      delete usersCache[targetId];
      await saveUsers();
      await sendMessage(config.token, chatId, `🗑️ ${name} (${targetId}) odstraněn.`, config.httpTimeoutMs);
      return;
    }

    if (command === "/setfolders") {
      const [targetId, ...folders] = args;
      if (!targetId || folders.length === 0) {
        await sendMessage(config.token, chatId, "Použití: /setfolders <chat_id> <folder1> [folder2...]", config.httpTimeoutMs);
        return;
      }
      const target = usersCache[targetId];
      if (!target) {
        await sendMessage(config.token, chatId, `Uživatel ${targetId} neexistuje.`, config.httpTimeoutMs);
        return;
      }
      target.allowed_folders = folders;
      await saveUsers();
      await sendMessage(config.token, chatId,
        `✅ Složky pro ${target.name}: ${folders.join(", ")}`,
        config.httpTimeoutMs);
      return;
    }
  }

  // ── Common commands ──
  if (command === "/start" || command === "/help") {
    let accessInfo;
    if (user.role === "admin") {
      accessInfo = "Přístup: vše (admin)";
    } else if (user.role === "ema_team") {
      accessInfo = `Přístup: ${ROLE_PRESETS.ema_team.folders.join(", ")}`;
    } else {
      const f = user.allowed_folders?.length ? user.allowed_folders.join(", ") : "(žádné složky)";
      accessInfo = `Přístup: ${f}\nMůžeš číst soubory a editovat .md soubory.`;
    }

    const adminCmds = user.role === "admin"
      ? "\n\nAdmin:\n/users — seznam\n/approve <id> <role> [folders]\n/deny <id>\n/revoke <id>\n/setfolders <id> <folders...>"
      : "";

    const mode = getChatMode(chatIdStr);
    await sendMessage(config.token, chatId,
      `Claude Terminal\n\n${accessInfo}\n\nAktuální režim: ${mode}\n/new — smazat historii\n/mode [fast|deep] — rychlost/detail\n/ping — ověřit bot\n/todo [text|done <id>|del <id>] — úkoly\n/cal [tomorrow|next|prep] — kalendář\n/download <cesta> — stáhnout soubor\n/image — generovat obrázek\n/rc <příkaz> — Remote Control (jednorázový)\n/rc on|off — RC mode (vše jde do Claude CLI)\n/rc status — stav fronty${adminCmds}`,
      config.httpTimeoutMs);
    return;
  }

  if (command === "/ping") {
    await sendMessage(config.token, chatId, "pong", config.httpTimeoutMs);
    return;
  }

  if (command === "/new") {
    await clearHistory(chatIdStr);
    await sendMessage(config.token, chatId, "Konverzace smazána.", config.httpTimeoutMs);
    return;
  }

  if (command === "/mode") {
    const wanted = String(args[0] || "").toLowerCase();
    if (!wanted) {
      await sendMessage(config.token, chatId, `Aktuální režim: ${getChatMode(chatIdStr)}. Použití: /mode fast|deep`, config.httpTimeoutMs);
      return;
    }
    if (!["fast", "deep"].includes(wanted)) {
      await sendMessage(config.token, chatId, "Použití: /mode fast|deep", config.httpTimeoutMs);
      return;
    }
    await setChatMode(chatIdStr, wanted);
    await sendMessage(config.token, chatId, `Režim nastaven na: ${wanted}`, config.httpTimeoutMs);
    return;
  }

  if (command === "/download") {
    if (args.length === 0) {
      await sendMessage(config.token, chatId, "Použití: /download <cesta>", config.httpTimeoutMs);
      return;
    }
    const dlPath = safeResolvePath(args.join(" "));
    if (!dlPath) {
      await sendMessage(config.token, chatId, `Cesta musí být uvnitř ${WORKSPACE_ROOT}`, config.httpTimeoutMs);
      return;
    }
    const dlCheck = canAccessPath(user, dlPath, "read");
    if (!dlCheck.ok) {
      await sendMessage(config.token, chatId, dlCheck.reason, config.httpTimeoutMs);
      return;
    }
    try {
      const buffer = await fs.readFile(dlPath);
      await sendTelegramDocument(config.token, chatId, buffer, path.basename(dlPath), null, config.httpTimeoutMs);
    } catch (e) {
      await sendMessage(config.token, chatId, `Chyba: ${e.message}`, config.httpTimeoutMs);
    }
    return;
  }

  if (command === "/todo") {
    await handleTodoCommand(config, chatId, args, user);
    return;
  }

  if (command === "/cal") {
    await handleCalCommand(config, chatId, args, user);
    return;
  }

  if (command === "/image") {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (!geminiKey) {
      await sendMessage(config.token, chatId, "GEMINI_API_KEY není nastaven.", config.httpTimeoutMs);
      return;
    }
    imageAwaitingPrompt.set(chatIdStr, true);
    await sendMessage(config.token, chatId, "Napiš prompt pro obrázek:", config.httpTimeoutMs);
    return;
  }

  if (command === "/rc") {
    const sub = args[0]?.toLowerCase();

    if (sub === "on") {
      rcModeActive.set(chatIdStr, true);
      await sendMessage(config.token, chatId, "RC mode ON. Všechny následující zprávy budou posílány Claude CLI.\nUkonči: /rc off", config.httpTimeoutMs);
      return;
    }
    if (sub === "off") {
      rcModeActive.delete(chatIdStr);
      await sendMessage(config.token, chatId, "RC mode OFF.", config.httpTimeoutMs);
      return;
    }
    if (sub === "status") {
      const inbox = await loadRcInbox();
      const pending = inbox.filter(i => i.status === "pending").length;
      const runningCount = inbox.filter(i => i.status === "running").length;
      const doneCount = inbox.filter(i => i.status === "done" || i.status === "failed").length;
      const modeStr = rcModeActive.get(chatIdStr) ? "ON" : "OFF";
      await sendMessage(config.token, chatId, `RC mode: ${modeStr}\nQueue: ${pending} pending, ${runningCount} running, ${doneCount} done/failed (${inbox.length} total)`, config.httpTimeoutMs);
      return;
    }

    // /rc <command> — single command
    if (args.length > 0) {
      const cmdText = args.join(" ");
      const inbox = await loadRcInbox();
      inbox.push({
        id: `rc_${Date.now()}`,
        command: cmdText,
        chatId: chatId,
        status: "pending",
        createdAt: new Date().toISOString(),
        startedAt: null,
        completedAt: null,
        result: null,
      });
      await saveRcInbox(inbox);
      await sendMessage(config.token, chatId, `RC queued: ${cmdText.slice(0, 100)}`, config.httpTimeoutMs);
      return;
    }

    // /rc with no args — help
    await sendMessage(config.token, chatId, "Remote Control:\n/rc on — zapnout RC mode\n/rc off — vypnout\n/rc status — stav fronty\n/rc <příkaz> — jednorázový příkaz", config.httpTimeoutMs);
    return;
  }

  // ── Image prompt response ──
  if (imageAwaitingPrompt.get(chatIdStr)) {
    imageAwaitingPrompt.delete(chatIdStr);
    const geminiKey = process.env.GEMINI_API_KEY;
    await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "upload_photo" }, config.httpTimeoutMs).catch(() => {});
    try {
      const base64 = await generateGeminiImage(text, geminiKey);
      await sendTelegramPhoto(config.token, chatId, base64, text.slice(0, 200), config.httpTimeoutMs);
    } catch (err) {
      await sendMessage(config.token, chatId, `Generování selhalo: ${err.message}`, config.httpTimeoutMs);
    }
    return;
  }

  // ── RC mode: queue non-command messages ──
  if (rcModeActive.get(chatIdStr) && !command) {
    const inbox = await loadRcInbox();
    inbox.push({
      id: `rc_${Date.now()}`,
      command: text,
      chatId: chatId,
      status: "pending",
      createdAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      result: null,
    });
    await saveRcInbox(inbox);
    await sendMessage(config.token, chatId, `RC queued: ${text.slice(0, 100)}${text.length > 100 ? "..." : ""}`, config.httpTimeoutMs);
    return;
  }

  // ── Ask Claude ──
  if (activeChats.has(chatIdStr)) {
    await sendMessage(config.token, chatId, "Stále zpracovávám předchozí zprávu...", config.httpTimeoutMs);
    return;
  }

  activeChats.set(chatIdStr, true);
  await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "typing" }, config.httpTimeoutMs).catch(() => {});

  void (async () => {
    try {
      const reply = await askClaude(config, chatId, text, user);
      const parts = reply.split("<<<SPLIT>>>").map(s => s.trim()).filter(Boolean);
      for (const part of parts) {
        await sendMessage(config.token, chatId, part, config.httpTimeoutMs);
      }
    } catch (error) {
      await sendMessage(config.token, chatId, `Error: ${String(error?.message || error)}`, config.httpTimeoutMs).catch(() => {});
      log(`Error chat_id=${chatId}: ${error?.message}`);
    } finally {
      activeChats.delete(chatIdStr);
    }
  })();
}

// ─── Callback query (inline buttons) ─────────────────────────────────────────

async function handleCallbackQuery(config, cq) {
  const fromIdStr = String(cq.from?.id);
  const [action, targetId, role] = (cq.data || "").split(":");

  // Todo list interactions — allowed for any approved user
  if (action === "todo") {
    const cbUser = getUser(fromIdStr);
    if (!cbUser || cbUser.status !== "approved") {
      await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id, text: "Nemáš přístup." }, config.httpTimeoutMs).catch(() => {});
      return;
    }
    await handleTodoCallback(config, cq, fromIdStr);
    return;
  }

  // Meeting transcription — allowed for any approved user
  if (action === "transcribe") {
    const cbUser = getUser(fromIdStr);
    if (!cbUser || cbUser.status !== "approved") {
      await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id, text: "Nemáš přístup." }, config.httpTimeoutMs).catch(() => {});
      return;
    }
    await handleTranscribeCallback(config, cq, fromIdStr);
    return;
  }

  // Meeting prep — allowed for any approved user
  if (action === "mtgprep") {
    const cbUser = getUser(fromIdStr);
    if (!cbUser || cbUser.status !== "approved") {
      await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id, text: "Nemáš přístup." }, config.httpTimeoutMs).catch(() => {});
      return;
    }
    await handleMeetingPrepCallback(config, cq, fromIdStr);
    return;
  }

  // Post-meeting actions — allowed for any approved user
  if (action === "mtgpost") {
    const cbUser = getUser(fromIdStr);
    if (!cbUser || cbUser.status !== "approved") {
      await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id, text: "Nemáš přístup." }, config.httpTimeoutMs).catch(() => {});
      return;
    }
    await handlePostMeetingCallback(config, cq, fromIdStr);
    return;
  }

  // Admin-only actions
  if (fromIdStr !== ADMIN_CHAT_ID) {
    await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id, text: "Nemáš oprávnění." }, config.httpTimeoutMs).catch(() => {});
    return;
  }
  const target = usersCache[targetId];

  if (!target) {
    await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id, text: "Uživatel nenalezen." }, config.httpTimeoutMs).catch(() => {});
    return;
  }

  let toastText = "";
  let msgText = "";

  if (action === "approve") {
    target.role = role;
    target.status = "approved";
    await saveUsers();
    toastText = `✅ ${target.name} schválen jako ${role}`;
    msgText = `✅ Schváleno: ${target.name} (${targetId}) — ${role}`;
    await sendMessage(config.token, Number(targetId),
      `✅ Přístup schválen! Role: ${role}.\n\nNapiš mi cokoliv nebo /help.`,
      config.httpTimeoutMs).catch(() => {});
  } else if (action === "deny") {
    target.status = "denied";
    await saveUsers();
    toastText = `❌ ${target.name} zamítnut`;
    msgText = `❌ Zamítnuto: ${target.name} (${targetId})`;
  }

  // Answer callback (removes loading spinner on button)
  await callTelegram(config.token, "answerCallbackQuery", {
    callback_query_id: cq.id,
    text: toastText,
  }, config.httpTimeoutMs).catch(() => {});

  // Edit original message to remove buttons and show result
  await callTelegram(config.token, "editMessageText", {
    chat_id: cq.message.chat.id,
    message_id: cq.message.message_id,
    text: msgText,
  }, config.httpTimeoutMs).catch(() => {});
}


// ─── Claude ───────────────────────────────────────────────────────────────────

async function askClaude(config, chatId, prompt, user) {
  const key = String(chatId);
  const mode = getChatMode(key);
  let persistedHistory = await loadHistory(key);
  persistedHistory.push({ role: "user", content: prompt });
  const historySummary = await loadHistorySummary(key);
  const compactHistory = fitHistoryToBudget(persistedHistory, HISTORY_MAX_INPUT_CHARS);
  const history = compactHistory
    .map(m => ({ role: m.role, content: m.content }))
    .filter(m => typeof m.content === "string" && m.content.trim().length > 0);
  const hasCalendar = !!(await getUserCalendarId(key).catch(() => null));
  const tools = await getToolsForUser(user, chatId);
  const systemPrompt = getSystemPrompt(user, mode, historySummary, hasCalendar);
  const maxIterations = mode === "deep" ? DEEP_MAX_TOOL_ITERATIONS : DEFAULT_MAX_TOOL_ITERATIONS;
  const maxTokens = mode === "deep" ? DEEP_MAX_TOKENS : FAST_MAX_TOKENS;
  let anyToolUsed = false;

  let iterations = 0;

  while (iterations < maxIterations) {
    iterations++;

    const params = {
      model: config.claudeModel,
      max_tokens: maxTokens,
      tools,
      messages: history,
    };
    if (systemPrompt) params.system = systemPrompt;

    const turn = await requestAgentTurn(config, params, prompt, history, mode);
    if (turn.provider === "gemini") {
      let reply = stripMarkdown(turn.text || "(fallback response missing)");
      persistedHistory.push({ role: "assistant", content: reply });
      persistedHistory = await maybeSummarizeHistory(config, key, persistedHistory, mode);
      await saveHistory(key, persistedHistory);
      log(`Done via fallback=gemini iterations=${iterations} chars=${reply.length}`);
      return reply;
    }

    const response = turn.response;

    if (response.stop_reason === "end_turn") {
      const reply = stripMarkdown(extractTextFromBlocks(response.content) || "(no response)");
      persistedHistory.push({ role: "assistant", content: reply });
      persistedHistory = await maybeSummarizeHistory(config, key, persistedHistory, mode);
      await saveHistory(key, persistedHistory);
      log(`Done iterations=${iterations} chars=${reply.length}`);
      return reply;
    }

    if (response.stop_reason === "tool_use") {
      anyToolUsed = true;
      history.push({ role: "assistant", content: response.content });

      const toolResults = [];
      for (const block of response.content) {
        if (block.type !== "tool_use") continue;
        log(`Tool: ${block.name} ${JSON.stringify(block.input).slice(0, 120)}`);
        const result = await executeTool(block.name, block.input, user, config, chatId);
        log(`Result: ${String(result).slice(0, 120)}`);
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: truncateText(String(result), TOOL_RESULT_CHAR_LIMIT).trim() || "(no output)",
        });
      }

      if (toolResults.length === 0) {
        let reply = stripMarkdown(extractTextFromBlocks(response.content) || "");
        if (!reply) {
          reply = "Došlo k chybě při volání nástroje. Zkus to prosím ještě jednou.";
        }
        log("Tool-use stop_reason without tool_use blocks; returning safe reply.");
        persistedHistory.push({ role: "assistant", content: reply });
        persistedHistory = await maybeSummarizeHistory(config, key, persistedHistory, mode);
        await saveHistory(key, persistedHistory);
        return reply;
      }

      history.push({ role: "user", content: toolResults });
      continue;
    }

    log(`Unexpected stop_reason: ${response.stop_reason}`);
    break;
  }

  const stopped = `(stopped after ${iterations} iterations)`;
  persistedHistory.push({ role: "assistant", content: stopped });
  persistedHistory = await maybeSummarizeHistory(config, key, persistedHistory, mode);
  await saveHistory(key, persistedHistory);
  return stopped;
}

// ─── Tool execution ───────────────────────────────────────────────────────────

async function executeTool(name, input, user, config = null, chatId = null) {
  switch (name) {
    case "bash": {
      if (user.role === "general") return "Error: bash is not available for your role.";
      const cwd = input.cwd ? safeResolvePath(String(input.cwd)) : WORKSPACE_ROOT;
      if (!cwd) return `Error: cwd must be inside ${WORKSPACE_ROOT}`;
      if (user.role !== "admin") {
        const check = canAccessPath(user, cwd, "read");
        if (!check.ok) return `Error: ${check.reason}`;
      }
      try {
        const { stdout, stderr } = await execAsync(String(input.command || ""), {
          cwd,
          timeout: 60000,
          maxBuffer: 5 * 1024 * 1024,
        });
        return [stdout, stderr].filter(Boolean).join("\n").trim() || "(no output)";
      } catch (error) {
        const out = [error.stdout, error.stderr].filter(Boolean).join("\n");
        return `Exit ${error.code}:\n${out || error.message}`.trim();
      }
    }

    case "read_file": {
      const fullPath = safeResolvePath(String(input.path || ""));
      if (!fullPath) return `Error: path must be inside ${WORKSPACE_ROOT}`;
      const check = canAccessPath(user, fullPath, "read");
      if (!check.ok) return `Error: ${check.reason}`;
      return await fs.readFile(fullPath, "utf8").catch(e => `Error: ${e.message}`);
    }

    case "write_file": {
      const fullPath = safeResolvePath(String(input.path || ""));
      if (!fullPath) return `Error: path must be inside ${WORKSPACE_ROOT}`;
      const check = canAccessPath(user, fullPath, "write");
      if (!check.ok) return `Error: ${check.reason}`;
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, String(input.content || ""), "utf8");
      return `Written: ${input.path} (${String(input.content || "").length} chars)`;
    }

    case "list_dir": {
      // No path: show accessible folders
      if (!input.path) {
        if (user.role === "admin") {
          const entries = await fs.readdir(WORKSPACE_ROOT, { withFileTypes: true }).catch(e => e.message);
          if (typeof entries === "string") return `Error: ${entries}`;
          return entries.map(e => `${e.isDirectory() ? "[DIR] " : "[FILE]"} ${e.name}`).join("\n");
        }
        const folders = user.role === "ema_team"
          ? ROLE_PRESETS.ema_team.folders
          : (user.allowed_folders || []);
        return `Your accessible folders:\n${folders.map(f => `[DIR] ${f}`).join("\n") || "(none)"}`;
      }

      const dirPath = safeResolvePath(String(input.path));
      if (!dirPath) return `Error: path must be inside ${WORKSPACE_ROOT}`;
      const check = canAccessPath(user, dirPath, "read");
      if (!check.ok) return `Error: ${check.reason}`;
      const entries = await fs.readdir(dirPath, { withFileTypes: true }).catch(e => e.message);
      if (typeof entries === "string") return `Error: ${entries}`;
      return entries.map(e => `${e.isDirectory() ? "[DIR] " : "[FILE]"} ${e.name}`).join("\n");
    }

    case "gemini_research": {
      const questions = Array.isArray(input.questions) ? input.questions : [String(input.questions || "")];
      const geminiKey = process.env.GEMINI_API_KEY;
      if (!geminiKey) return "Error: GEMINI_API_KEY not configured";

      const prompt = `Answer each question thoroughly with specific facts, statistics, and sources where available.\n\n${questions.map((q, i) => `${i + 1}. ${q}`).join("\n")}`;

      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              tools: [{ googleSearch: {} }],
            }),
          }
        );
        const data = await res.json();
        if (data.error) return `Gemini error: ${data.error.message}`;
        const text = data.candidates?.[0]?.content?.parts?.find(p => p.text)?.text || "";
        const sources = data.candidates?.[0]?.groundingMetadata?.groundingChunks
          ?.map(c => c.web?.uri).filter(Boolean) || [];
        const sourceBlock = sources.length > 0 ? `\n\nSources:\n${sources.map(s => `• ${s}`).join("\n")}` : "";
        return text + sourceBlock;
      } catch (e) {
        return `Research error: ${e.message}`;
      }
    }

    case "send_file": {
      const filePath = safeResolvePath(String(input.path || ""));
      if (!filePath) return `Error: path must be inside ${WORKSPACE_ROOT}`;
      const check = canAccessPath(user, filePath, "read");
      if (!check.ok) return `Error: ${check.reason}`;
      if (!config || !chatId) return "Error: send_file not available in this context";
      try {
        const buffer = await fs.readFile(filePath);
        await sendTelegramDocument(config.token, chatId, buffer, path.basename(filePath), input.caption || null, 60000);
        return `File sent: ${path.basename(filePath)}`;
      } catch (e) {
        return `Error sending file: ${e.message}`;
      }
    }

    case "create_calendar_event": {
      if (!chatId) return "Error: create_calendar_event not available in this context";
      try {
        const event = await createCalendarEvent(
          String(chatId),
          String(input.summary || ""),
          String(input.start || ""),
          String(input.end || ""),
          input.description ? String(input.description) : undefined
        );
        return `Událost vytvořena: "${event.summary}" (${event.start?.dateTime || event.start?.date})`;
      } catch (e) {
        return `Error: ${e.message}`;
      }
    }

    case "get_todos": {
      if (!chatId) return "Error: get_todos not available in this context";
      const includeDone = Boolean(input.include_done);
      const todos = await loadTodos();
      const { key, list } = ensureUserTodos(todos, String(chatId), user);
      const filtered = includeDone ? list : list.filter(t => !t.done);
      if (filtered.length === 0) return includeDone ? "No tasks found." : "No open tasks found.";
      return filtered
        .sort((a, b) => Number(a.done) - Number(b.done) || a.id - b.id)
        .map(t => `${t.done ? "✓" : "•"} #${t.id} ${t.text}${t.due ? ` (due ${t.due})` : ""}`)
        .join("\n");
    }

    case "add_todo": {
      if (!chatId) return "Error: add_todo not available in this context";
      const todoText = String(input.text || "").trim();
      if (!todoText) return "Error: empty task text";
      const todos = await loadTodos();
      const { list: userTodos } = ensureUserTodos(todos, String(chatId), user);
      const id = (userTodos.length > 0 ? Math.max(...userTodos.map(t => t.id)) : 0) + 1;
      userTodos.push({ id, text: todoText, done: false, due: input.due || null, created: new Date().toISOString() });
      await saveTodos(todos);
      return `Task #${id} added: ${todoText}`;
    }

    case "complete_todo": {
      if (!chatId) return "Error: complete_todo not available in this context";
      const todos = await loadTodos();
      const { list: userTodos } = ensureUserTodos(todos, String(chatId), user);
      const item = userTodos.find(t => t.id === Number(input.task_id));
      if (!item) return `Error: task #${input.task_id} not found`;
      item.done = true;
      await saveTodos(todos);
      return `Task #${item.id} marked as done: ${item.text}`;
    }

    case "delete_todo": {
      if (!chatId) return "Error: delete_todo not available in this context";
      const todos = await loadTodos();
      const { list: userTodos } = ensureUserTodos(todos, String(chatId), user);
      const idx = userTodos.findIndex(t => t.id === Number(input.task_id));
      if (idx === -1) return `Error: task #${input.task_id} not found`;
      const [removed] = userTodos.splice(idx, 1);
      await saveTodos(todos);
      return `Task #${removed.id} deleted: ${removed.text}`;
    }

    case "get_calendar_events": {
      if (!chatId) return "Error: get_calendar_events not available in this context";
      const when = String(input.when || "today").toLowerCase();
      if (!["today", "tomorrow", "next"].includes(when)) return "Error: 'when' must be one of today|tomorrow|next";
      try {
        if (when === "today") {
          const events = await getTodayEvents(String(chatId));
          if (events === null) return "Calendar not configured for this user.";
          if (!events || events.length === 0) return "No events today.";
          return events.map(formatCalEvent).join("\n");
        }
        if (when === "next") {
          const event = await getNextEvent(String(chatId));
          if (!event) return "No upcoming event.";
          return formatCalEvent(event);
        }
        const calId = await getUserCalendarId(String(chatId));
        if (!calId) return "Calendar not configured for this user.";
        const calendar = await getGCalClient();
        const now = new Date();
        const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
        const dayAfter = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
        const res = await calendar.events.list({
          calendarId: calId,
          timeMin: tomorrow.toISOString(),
          timeMax: dayAfter.toISOString(),
          singleEvents: true,
          orderBy: "startTime",
        });
        const events = res.data.items || [];
        if (events.length === 0) return "No events tomorrow.";
        return events.map(formatCalEvent).join("\n");
      } catch (e) {
        return `Error: ${e.message}`;
      }
    }

    default:
      return `Unknown tool: ${name}`;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toPositiveInt(value, fallback) {
  const n = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function asTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return extractTextFromBlocks(content);
  if (content == null) return "";
  return String(content);
}

function truncateText(text, limit) {
  const t = String(text || "");
  if (t.length <= limit) return t;
  return `${t.slice(0, limit)}\n...[truncated ${t.length - limit} chars]`;
}

function extractTextFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return asTextContent(blocks);
  return blocks
    .filter(b => b && b.type === "text" && typeof b.text === "string")
    .map(b => b.text)
    .join("\n")
    .trim();
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function getTzNow(tz) {
  return new Date(new Date().toLocaleString("en-US", { timeZone: tz }));
}

function getDateParts(dayOffset, tz) {
  const d = getTzNow(tz);
  d.setDate(d.getDate() + dayOffset);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    isoDate: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
  };
}

function minutesToLocalDateTime(isoDate, minutes) {
  const hh = Math.floor(minutes / 60);
  const mm = minutes % 60;
  return `${isoDate}T${pad2(hh)}:${pad2(mm)}:00`;
}

async function requestAgentTurn(config, params, originalPrompt, currentHistory, mode) {
  let lastError = null;
  try {
    const response = await config.anthropic.messages.create(params);
    return { provider: "anthropic", response, model: params.model };
  } catch (err) {
    lastError = err;
    log(`Primary model failed (${params.model}): ${err.message}`);
  }

  if (ENABLE_MODEL_FALLBACKS && FALLBACK_CLAUDE_MODEL && FALLBACK_CLAUDE_MODEL !== params.model) {
    try {
      const retryParams = { ...params, model: FALLBACK_CLAUDE_MODEL, max_tokens: Math.min(params.max_tokens, 4096) };
      const response = await config.anthropic.messages.create(retryParams);
      log(`Fallback model succeeded (${FALLBACK_CLAUDE_MODEL})`);
      return { provider: "anthropic", response, model: FALLBACK_CLAUDE_MODEL };
    } catch (err) {
      lastError = err;
      log(`Fallback Claude failed (${FALLBACK_CLAUDE_MODEL}): ${err.message}`);
    }
  }

  if (ENABLE_GEMINI_TEXT_FALLBACK) {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (geminiKey) {
      const summary = summarizeHistoryForFallback(currentHistory);
      const text = await generateGeminiTextFallback(originalPrompt, summary, mode, geminiKey, lastError?.message);
      return { provider: "gemini", text, model: GEMINI_TEXT_MODEL };
    }
  }

  throw lastError || new Error("All model fallbacks failed");
}

function summarizeHistoryForFallback(history) {
  const compact = history
    .slice(-12)
    .map(m => `${m.role === "assistant" ? "Assistant" : "User"}: ${truncateText(asTextContent(m.content), 1200)}`)
    .join("\n");
  return truncateText(compact, 12000);
}

async function generateGeminiTextFallback(originalPrompt, historySummary, mode, geminiKey, failReason = "") {
  const style = mode === "deep"
    ? "Provide a detailed but practical answer."
    : "Keep it concise and execution-focused.";
  const prompt = [
    "You are fallback assistant for a Telegram productivity bot.",
    style,
    "IMPORTANT: You do not have tool access in fallback mode.",
    "Never claim that you checked calendar, files, todos, or executed actions.",
    "If user asks for tool-based action, say it is temporarily unavailable and ask to retry shortly.",
    failReason ? `Primary model failed with: ${failReason}` : "",
    "Conversation context:",
    historySummary || "(none)",
    "Latest user message:",
    originalPrompt,
  ].filter(Boolean).join("\n\n");

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TEXT_MODEL}:generateContent?key=${geminiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const err = data?.error?.message || `Gemini ${res.status}`;
    throw new Error(`Gemini fallback failed: ${err}`);
  }
  const text = data.candidates?.[0]?.content?.parts?.find(p => p.text)?.text?.trim();
  return text || "Fallback model returned empty response.";
}

async function summarizeMessages(config, olderMessages, existingSummary, mode) {
  const serialized = olderMessages
    .map(m => `${m.role === "assistant" ? "Assistant" : "User"}: ${truncateText(asTextContent(m.content), 1500)}`)
    .join("\n");
  const prompt = [
    "Summarize the following conversation memory for future assistant context.",
    "Keep only durable facts, user preferences, constraints, unfinished tasks, and decisions.",
    "Do not include filler. Keep it under 25 lines.",
    existingSummary ? `Existing summary:\n${existingSummary}` : "",
    `New messages:\n${serialized}`,
  ].filter(Boolean).join("\n\n");

  try {
    const response = await config.anthropic.messages.create({
      model: config.claudeModel,
      max_tokens: mode === "deep" ? 1200 : 700,
      messages: [{ role: "user", content: prompt }],
    });
    const text = extractTextFromBlocks(response.content);
    if (text) return text;
  } catch (err) {
    log(`History summary via Claude failed: ${err.message}`);
  }

  try {
    const geminiKey = process.env.GEMINI_API_KEY;
    if (geminiKey) {
      return await generateGeminiTextFallback(prompt, "", "fast", geminiKey, "history-summary");
    }
  } catch (err) {
    log(`History summary via Gemini failed: ${err.message}`);
  }

  return truncateText(serialized, 6000);
}

async function backupDataFile(filePath, label) {
  if (!String(process.env.ENABLE_DATA_BACKUPS || "true").toLowerCase().match(/^(1|true|yes)$/)) return;
  const exists = await fs.access(filePath).then(() => true).catch(() => false);
  if (!exists) return;
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const ext = path.extname(filePath) || ".bak";
  const name = `${label}-${ts}${ext}`;
  const dst = path.join(BACKUP_DIR, name);
  await fs.copyFile(filePath, dst).catch(() => {});
  const keep = toPositiveInt(process.env.BACKUP_KEEP_FILES, 30);
  const files = await fs.readdir(BACKUP_DIR).catch(() => []);
  const same = files.filter(f => f.startsWith(`${label}-`)).sort();
  if (same.length > keep) {
    const remove = same.slice(0, same.length - keep);
    for (const f of remove) await fs.unlink(path.join(BACKUP_DIR, f)).catch(() => {});
  }
}

async function checkRuntimePrereqs() {
  const hasGoogleApi = await import("googleapis").then(() => true).catch(() => false);
  if (!hasGoogleApi) {
    log("Warning: googleapis is missing. /cal features will fail until 'npm install' runs on server.");
  }
  const todosExists = await fs.access(TODOS_FILE).then(() => true).catch(() => false);
  if (!todosExists) {
    log(`Info: todo store not found yet at ${TODOS_FILE}; it will be created on first write.`);
  }
}

async function generateGeminiImage(prompt, geminiKey) {
  const model = process.env.IMAGE_MODEL || "gemini-2.5-flash-image";
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ["IMAGE", "TEXT"] },
      }),
    }
  );
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Gemini ${res.status}: ${txt.slice(0, 200)}`);
  }
  const data = await res.json();
  const parts = data.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    if (part.inlineData?.data) return part.inlineData.data; // base64
  }
  const textPart = parts.find(p => p.text);
  if (textPart) throw new Error(`Model vrátil text místo obrázku: ${textPart.text.slice(0, 200)}`);
  throw new Error(`Žádný obrázek v odpovědi: ${JSON.stringify(data).slice(0, 200)}`);
}

async function sendTelegramPhoto(token, chatId, base64, caption, timeoutMs) {
  const formData = new FormData();
  formData.append("chat_id", String(chatId));
  if (caption) formData.append("caption", caption.slice(0, 1024));
  const buffer = Buffer.from(base64, "base64");
  formData.append("photo", new Blob([buffer], { type: "image/png" }), "image.png");
  const res = await fetch(`${TELEGRAM_API_BASE_URL}/bot${token}/sendPhoto`, {
    method: "POST",
    body: formData,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(`sendPhoto failed: ${JSON.stringify(d)}`);
  }
}

function safeResolvePath(inputPath) {
  const full = path.isAbsolute(inputPath)
    ? inputPath
    : path.resolve(WORKSPACE_ROOT, inputPath);
  if (!full.startsWith(WORKSPACE_ROOT)) return null;
  return full;
}

async function transcribeVoice(botToken, fileId, geminiKey) {
  const fileInfo = await callTelegramRaw(botToken, "getFile", { file_id: fileId });
  const filePath = fileInfo?.file_path;
  if (!filePath) throw new Error("getFile returned empty path");
  const audioBuffer = await downloadTelegramFileBuffer(botToken, filePath);
  const audioBase64 = audioBuffer.toString("base64");

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { inlineData: { mimeType: "audio/ogg", data: audioBase64 } },
            { text: "Transcribe this voice message accurately. Output only the spoken text, nothing else. Preserve the original language." },
          ],
        }],
      }),
    }
  );
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return (data.candidates?.[0]?.content?.parts?.find(p => p.text)?.text || "").trim();
}

async function callTelegramRaw(token, method, params) {
  const res = await fetch(`${TELEGRAM_API_BASE_URL}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram ${method} error: ${JSON.stringify(data)}`);
  return data.result;
}

async function callTelegram(token, method, payload, timeoutMs = 20000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch(`${TELEGRAM_API_BASE_URL}/bot${token}/${method}`, {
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

function isTelegramCloudApi() {
  return TELEGRAM_API_BASE_URL.includes("api.telegram.org");
}

function isTelegramCloudFileTooBigError(message) {
  return String(message || "").toLowerCase().includes("file is too big");
}

function formatMb(bytes) {
  return (Number(bytes || 0) / (1024 * 1024)).toFixed(1);
}

async function downloadTelegramFileBuffer(botToken, filePathRaw) {
  const filePath = String(filePathRaw || "");
  if (!filePath) throw new Error("Empty Telegram file path");

  if ((TELEGRAM_LOCAL_MODE || !isTelegramCloudApi()) && path.isAbsolute(filePath)) {
    return await fs.readFile(filePath);
  }

  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const downloadUrl = `${TELEGRAM_API_BASE_URL}/file/bot${botToken}/${encodedPath}`;
  const fileRes = await fetch(downloadUrl);
  if (!fileRes.ok) {
    const txt = await fileRes.text().catch(() => "");
    throw new Error(`Download failed: ${fileRes.status} ${txt.slice(0, 200)}`.trim());
  }
  return Buffer.from(await fileRes.arrayBuffer());
}

async function sendMessage(token, chatId, text, timeoutMs) {
  const chunks = splitText(String(text || ""));
  for (const chunk of chunks) {
    await callTelegram(token, "sendMessage", {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true,
    }, timeoutMs);
  }
}

function splitText(text) {
  const t = text.trim() || "(empty)";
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

async function loadRcInbox() {
  try { return JSON.parse(await fs.readFile(RC_INBOX_FILE, "utf8")); }
  catch { return []; }
}

async function saveRcInbox(items) {
  await fs.writeFile(RC_INBOX_FILE, JSON.stringify(items, null, 2), "utf8");
}

async function loadState(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return { last_update_id: Number(parsed.last_update_id || 0) };
  } catch {
    return { last_update_id: 0 };
  }
}

async function saveState(filePath, state) {
  await fs.writeFile(filePath, JSON.stringify(state, null, 2), "utf8");
}

async function acquireLock(lockFile) {
  while (true) {
    try {
      await fs.writeFile(lockFile, JSON.stringify({ pid: process.pid, ts: new Date().toISOString() }), { flag: "wx" });
      return async () => { try { await fs.unlink(lockFile); } catch {} };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const stale = await fs.readFile(lockFile, "utf8").then(JSON.parse).catch(() => null);
      if (stale?.pid) {
        try { process.kill(stale.pid, 0); throw new Error(`Bot already running (pid=${stale.pid}). Stop it first.`); } catch (e) {
          if (e.message.includes("already running")) throw e;
        }
      }
      await fs.unlink(lockFile).catch(() => {});
    }
  }
}

function resolveModel(name) {
  const map = { sonnet: "claude-sonnet-4-6", haiku: "claude-haiku-4-5-20251001", opus: "claude-opus-4-6" };
  return map[name.toLowerCase()] || name;
}

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function stripMarkdown(text) {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/_{2}([^_\n]+)_{2}/g, "$1")
    .replace(/_([^_\n]+)_/g, "$1")
    .replace(/^[-*_]{3,}\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ─── F4: Send document ────────────────────────────────────────────────────────

async function sendTelegramDocument(token, chatId, buffer, filename, caption, timeoutMs) {
  const formData = new FormData();
  formData.append("chat_id", String(chatId));
  if (caption) formData.append("caption", caption.slice(0, 1024));
  formData.append("document", new Blob([buffer]), filename);
  const res = await fetch(`${TELEGRAM_API_BASE_URL}/bot${token}/sendDocument`, {
    method: "POST",
    body: formData,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(`sendDocument failed: ${JSON.stringify(d)}`);
  }
}

// ─── F1: Todo list ────────────────────────────────────────────────────────────

async function loadTodos() {
  try {
    const raw = JSON.parse(await fs.readFile(TODOS_FILE, "utf8"));
    return normalizeTodosStore(raw);
  } catch {
    return {};
  }
}

async function saveTodos(todos) {
  await backupDataFile(TODOS_FILE, "todos");
  await fs.mkdir(path.dirname(TODOS_FILE), { recursive: true });
  await fs.writeFile(TODOS_FILE, JSON.stringify(todos, null, 2), "utf8");
}

function normalizeTodoItem(item, fallbackId) {
  if (item == null) {
    return {
      id: fallbackId,
      text: "(empty task)",
      done: false,
      due: null,
      created: new Date().toISOString(),
    };
  }
  if (typeof item === "string") {
    return {
      id: fallbackId,
      text: item,
      done: false,
      due: null,
      created: new Date().toISOString(),
    };
  }
  const id = Number.isFinite(Number(item.id)) ? Number(item.id) : fallbackId;
  return {
    id,
    text: String(item.text ?? item.task ?? item.title ?? item.name ?? "").trim() || `(task #${id})`,
    done: Boolean(item.done ?? item.completed ?? item.is_done ?? false),
    due: item.due ? String(item.due) : null,
    created: item.created ? String(item.created) : new Date().toISOString(),
  };
}

function normalizeTodoList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((item, idx) => normalizeTodoItem(item, idx + 1));
}

function normalizeTodosStore(raw) {
  const out = {};
  if (Array.isArray(raw)) {
    const grouped = raw.some(i => i && typeof i === "object" && i.chat_id);
    if (grouped) {
      for (const item of raw) {
        const key = String(item?.chat_id || "_global");
        if (!out[key]) out[key] = [];
        out[key].push(normalizeTodoItem(item, out[key].length + 1));
      }
    } else {
      out._global = normalizeTodoList(raw);
    }
    return out;
  }

  if (!raw || typeof raw !== "object") return out;

  const candidateRoot = raw.todos && typeof raw.todos === "object" ? raw.todos : raw;
  for (const [key, value] of Object.entries(candidateRoot)) {
    if (Array.isArray(value)) {
      out[String(key)] = normalizeTodoList(value);
      continue;
    }
    if (value && typeof value === "object" && Array.isArray(value.items)) {
      out[String(key)] = normalizeTodoList(value.items);
      continue;
    }
    if (value && typeof value === "object" && Array.isArray(value.tasks)) {
      out[String(key)] = normalizeTodoList(value.tasks);
      continue;
    }
    if (value && typeof value === "object" && Array.isArray(value.todos)) {
      out[String(key)] = normalizeTodoList(value.todos);
      continue;
    }
    if (value && typeof value === "object" && ("text" in value || "task" in value || "title" in value)) {
      out[String(key)] = normalizeTodoList([value]);
    }
  }

  if (Array.isArray(raw.items)) out._global = normalizeTodoList(raw.items);
  return out;
}

function ensureUserTodos(todos, chatIdStr, user = null) {
  if (todos[chatIdStr]) {
    todos[chatIdStr] = normalizeTodoList(todos[chatIdStr]);
    return { key: chatIdStr, list: todos[chatIdStr], migrated: false };
  }

  const userChatId = user?.chat_id ? String(user.chat_id) : null;
  const aliases = [userChatId, "_global"].filter(Boolean);
  for (const alias of aliases) {
    if (!todos[alias]) continue;
    todos[chatIdStr] = normalizeTodoList(todos[alias]);
    return { key: chatIdStr, list: todos[chatIdStr], migrated: alias !== chatIdStr };
  }

  const buckets = Object.keys(todos).filter(k => Array.isArray(todos[k]) && todos[k].length > 0);
  if (user?.role === "admin" && buckets.length === 1) {
    const only = buckets[0];
    todos[chatIdStr] = normalizeTodoList(todos[only]);
    return { key: chatIdStr, list: todos[chatIdStr], migrated: only !== chatIdStr };
  }

  todos[chatIdStr] = [];
  return { key: chatIdStr, list: todos[chatIdStr], migrated: false };
}

async function handleTodoCommand(config, chatId, args, user) {
  const chatIdStr = String(chatId);
  const todos = await loadTodos();
  const { list: userTodos, migrated } = ensureUserTodos(todos, chatIdStr, user);
  if (migrated) await saveTodos(todos);

  if (args[0] === "done" && args[1]) {
    const id = parseInt(args[1]);
    const item = userTodos.find(t => t.id === id);
    if (!item) return sendMessage(config.token, chatId, `Úkol #${id} nenalezen.`, config.httpTimeoutMs);
    item.done = true;
    await saveTodos(todos);
    return sendMessage(config.token, chatId, `✅ Hotovo: ${item.text}`, config.httpTimeoutMs);
  }

  if (args[0] === "del" && args[1]) {
    const id = parseInt(args[1]);
    const idx = userTodos.findIndex(t => t.id === id);
    if (idx === -1) return sendMessage(config.token, chatId, `Úkol #${id} nenalezen.`, config.httpTimeoutMs);
    const [removed] = userTodos.splice(idx, 1);
    await saveTodos(todos);
    return sendMessage(config.token, chatId, `🗑️ Smazáno: ${removed.text}`, config.httpTimeoutMs);
  }

  if (args.length > 0) {
    const text = args.join(" ");
    const id = (userTodos.length > 0 ? Math.max(...userTodos.map(t => t.id)) : 0) + 1;
    userTodos.push({ id, text, done: false, due: null, created: new Date().toISOString() });
    await saveTodos(todos);
    return sendMessage(config.token, chatId, `✅ Přidán úkol #${id}: ${text}`, config.httpTimeoutMs);
  }

  const open = userTodos.filter(t => !t.done);
  if (open.length === 0) return sendMessage(config.token, chatId, "Žádné otevřené úkoly.", config.httpTimeoutMs);
  await callTelegram(config.token, "sendMessage", {
    chat_id: chatId,
    text: `📋 Otevřené úkoly (${open.length}):`,
    reply_markup: {
      inline_keyboard: open.map(t => [{
        text: `#${t.id} ${t.text.slice(0, 55)}`,
        callback_data: `todo:detail:${t.id}:${chatIdStr}`,
      }]),
    },
  }, config.httpTimeoutMs);
}

async function handleTodoCallback(config, cq, fromIdStr) {
  const parts = (cq.data || "").split(":");
  const subAction = parts[1];
  const taskId = parseInt(parts[2]);
  const chatIdStr = parts[3] || fromIdStr;

  await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id }, config.httpTimeoutMs).catch(() => {});

  const todos = await loadTodos();
  const cbUser = getUser(fromIdStr);
  const { list: userTodos, migrated } = ensureUserTodos(todos, chatIdStr, cbUser);
  if (migrated) await saveTodos(todos);

  if (subAction === "detail") {
    const item = userTodos.find(t => t.id === taskId);
    if (!item) {
      await callTelegram(config.token, "editMessageText", {
        chat_id: cq.message.chat.id,
        message_id: cq.message.message_id,
        text: "Úkol nenalezen.",
        reply_markup: { inline_keyboard: [] },
      }, config.httpTimeoutMs).catch(() => {});
      return;
    }
    const created = new Date(item.created).toLocaleString("cs-CZ", { timeZone: "Europe/Prague" });
    await callTelegram(config.token, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: `📋 Úkol #${item.id}\n\n${item.text}\n\nVytvořeno: ${created}`,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ Splněno", callback_data: `todo:done:${taskId}:${chatIdStr}` },
            { text: "🗑️ Smazat", callback_data: `todo:del:${taskId}:${chatIdStr}` },
          ],
          [{ text: "← Zpět na seznam", callback_data: `todo:view:0:${chatIdStr}` }],
        ],
      },
    }, config.httpTimeoutMs).catch(() => {});
    return;
  }

  if (subAction === "done") {
    const item = userTodos.find(t => t.id === taskId);
    if (item) { item.done = true; await saveTodos(todos); }
    await showTodoList(config, cq, chatIdStr, todos);
    return;
  }

  if (subAction === "del") {
    const idx = userTodos.findIndex(t => t.id === taskId);
    if (idx !== -1) { userTodos.splice(idx, 1); await saveTodos(todos); }
    await showTodoList(config, cq, chatIdStr, todos);
    return;
  }

  if (subAction === "view") {
    await showTodoList(config, cq, chatIdStr, todos);
    return;
  }
}

async function showTodoList(config, cq, chatIdStr, todos) {
  const open = (todos[chatIdStr] || []).filter(t => !t.done);
  await callTelegram(config.token, "editMessageText", {
    chat_id: cq.message.chat.id,
    message_id: cq.message.message_id,
    text: open.length === 0 ? "✅ Všechny úkoly splněny!" : `📋 Otevřené úkoly (${open.length}):`,
    reply_markup: {
      inline_keyboard: open.map(t => [{
        text: `#${t.id} ${t.text.slice(0, 55)}`,
        callback_data: `todo:detail:${t.id}:${chatIdStr}`,
      }]),
    },
  }, config.httpTimeoutMs).catch(() => {});
}

async function sendMorningReminders(config) {
  const todos = await loadTodos();
  for (const [chatIdStr, userTodos] of Object.entries(todos)) {
    const u = getUser(chatIdStr);
    if (!u || u.status !== "approved") continue;
    const open = userTodos.filter(t => !t.done);
    if (open.length === 0) continue;
    const list = open.map(t => `• #${t.id} ${t.text}`).join("\n");
    await sendMessage(config.token, Number(chatIdStr), `Dobré ráno! Tvé úkoly:\n${list}`, config.httpTimeoutMs).catch(() => {});
  }
}

async function getReminderDate() {
  try { return (await fs.readFile(REMINDER_DATE_FILE, "utf8")).trim(); } catch { return ""; }
}
async function setReminderDate(date) {
  await fs.writeFile(REMINDER_DATE_FILE, date, "utf8");
}

// ─── F3: Meeting management ──────────────────────────────────────────────────

async function loadCalSyncState() {
  try {
    return JSON.parse(await fs.readFile(CAL_SYNC_STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function saveCalSyncState(data) {
  await fs.mkdir(path.dirname(CAL_SYNC_STATE_FILE), { recursive: true });
  await fs.writeFile(CAL_SYNC_STATE_FILE, JSON.stringify(data, null, 2), "utf8");
}

async function loadMeetingState() {
  try {
    return JSON.parse(await fs.readFile(MEETING_STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function saveMeetingState(data) {
  await backupDataFile(MEETING_STATE_FILE, "meeting-state");
  await fs.mkdir(path.dirname(MEETING_STATE_FILE), { recursive: true });
  await fs.writeFile(MEETING_STATE_FILE, JSON.stringify(data, null, 2), "utf8");
}

function slugify(text) {
  return (text || "meeting")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50);
}

async function pollCalendarForNewEvents(config) {
  const saExists = await fs.access(GCAL_SA_FILE).then(() => true).catch(() => false);
  if (!saExists) return;

  const syncState = await loadCalSyncState();
  const calendar = await getGCalClient();

  for (const [chatIdStr, u] of Object.entries(usersCache)) {
    if (u.status !== "approved") continue;
    const calId = await getUserCalendarId(chatIdStr).catch(() => null);
    if (!calId) continue;

    try {
      const userState = syncState[chatIdStr] || { syncToken: null, knownEventIds: {}, initialSyncDone: false };
      const isInitialSync = !userState.syncToken;
      let params = { calendarId: calId };

      if (userState.syncToken) {
        params.syncToken = userState.syncToken;
      } else {
        // First sync: get future events only — will NOT send offers
        params.timeMin = new Date().toISOString();
        params.maxResults = 50;
        params.singleEvents = false;
      }

      let allItems = [];
      let pageToken = null;
      let nextSyncToken = null;

      do {
        if (pageToken) params.pageToken = pageToken;
        const res = await calendar.events.list(params);
        allItems.push(...(res.data.items || []));
        pageToken = res.data.nextPageToken || null;
        if (res.data.nextSyncToken) nextSyncToken = res.data.nextSyncToken;
        // Remove syncToken for pagination (only used on first request)
        delete params.syncToken;
      } while (pageToken);

      for (const event of allItems) {
        if (event.status === "cancelled") {
          delete userState.knownEventIds[event.id];
          continue;
        }

        const startTime = event.start?.dateTime || event.start?.date;
        if (!startTime || !event.summary) continue;

        const isFuture = new Date(startTime) > new Date();
        const isNew = !userState.knownEventIds[event.id];

        if (isNew && isFuture && !isInitialSync) {
          userState.knownEventIds[event.id] = startTime;
          await sendNewEventPrepOffer(config, chatIdStr, event);
        } else {
          userState.knownEventIds[event.id] = startTime;
        }
      }

      if (nextSyncToken) userState.syncToken = nextSyncToken;
      syncState[chatIdStr] = userState;
    } catch (err) {
      if (err?.code === 410 || err?.response?.status === 410) {
        // Sync token expired — reset
        syncState[chatIdStr] = { syncToken: null, knownEventIds: {} };
        log(`Cal sync token expired for ${chatIdStr}, resetting`);
      } else {
        log(`Cal sync error for ${chatIdStr}: ${err?.message || err}`);
      }
    }
  }

  await saveCalSyncState(syncState);
}

async function findMatchingCalendarEvent(chatIdStr) {
  const calId = await getUserCalendarId(chatIdStr).catch(() => null);
  if (!calId) return [];
  const calendar = await getGCalClient();
  const now = new Date();
  const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
  const res = await calendar.events.list({
    calendarId: calId,
    timeMin: twoHoursAgo.toISOString(),
    timeMax: new Date(now.getTime() + 30 * 60 * 1000).toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    conferenceDataVersion: 1,
  });
  return (res.data.items || []).filter(e => e.summary);
}

async function sendNewEventPrepOffer(config, chatIdStr, event) {
  const start = event.start?.dateTime || event.start?.date;
  const tz = process.env.TIMEZONE || "Europe/Prague";
  const startFormatted = new Date(start).toLocaleString("cs-CZ", {
    timeZone: tz, day: "numeric", month: "numeric", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
  const attendees = event.attendees?.map(a => a.displayName || a.email).join(", ") || "bez účastníků";
  const hasGMeet = !!(event.conferenceData?.entryPoints?.some(e => e.entryPointType === "video"));
  const meetIcon = hasGMeet ? "💻" : "🏢";

  // Save event to meeting state immediately (without prep yet)
  const meetingState = await loadMeetingState();
  const dateStr = new Date(start).toISOString().slice(0, 10);
  const slug = slugify(event.summary);
  const folderName = `${dateStr}-${slug}`;
  const folderPath = path.join(EVENTS_DIR, folderName);

  meetingState[event.id] = {
    calendarEventId: event.id,
    userId: chatIdStr,
    title: event.summary || "meeting",
    startTime: start,
    endTime: event.end?.dateTime || event.end?.date,
    attendees: event.attendees?.map(a => a.email) || [],
    organizer: event.organizer?.email || "",
    hasGoogleMeet: hasGMeet,
    meetLink: event.conferenceData?.entryPoints?.find(e => e.entryPointType === "video")?.uri || "",
    folderPath,
    prepDocPath: null,
    userContext: null,
    prepStatus: "awaiting_context",
    status: "pre_meeting",
    created: new Date().toISOString(),
  };
  await saveMeetingState(meetingState);

  await callTelegram(config.token, "sendMessage", {
    chat_id: Number(chatIdStr),
    text: `${meetIcon} Nová schůzka v kalendáři:\n*${event.summary}*\n${startFormatted}\nÚčastníci: ${attendees}\n\nO čem bude? Pošli mi téma (text nebo hlasovku), ať připravím podklady.`,
    parse_mode: "Markdown",
    reply_markup: {
      inline_keyboard: [[
        { text: "Zadat téma", callback_data: `mtgprep:context:${event.id}` },
        { text: "Přeskočit", callback_data: `mtgprep:skip:${event.id}` },
      ]],
    },
  }, config.httpTimeoutMs).catch((err) => {
    log(`Failed to send prep offer to ${chatIdStr}: ${err?.message}`);
  });
}

function isEventToday(startTime) {
  const tz = process.env.TIMEZONE || "Europe/Prague";
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: tz }));
  const eventDate = new Date(new Date(startTime).toLocaleString("en-US", { timeZone: tz }));
  return now.toDateString() === eventDate.toDateString();
}

async function generateMeetingPrep(event, userId, config, userContext = null) {
  const eventTitle = event.summary || "meeting";
  const attendees = event.attendees?.map(a => ({
    name: a.displayName || a.email.split("@")[0],
    email: a.email,
    organizer: a.organizer || false,
  })) || [];
  const start = event.start?.dateTime || event.start?.date;
  const end = event.end?.dateTime || event.end?.date;
  const description = event.description || "";
  const location = event.location || "";
  const hasGMeet = !!(event.conferenceData?.entryPoints?.some(e => e.entryPointType === "video"));
  const meetLink = event.conferenceData?.entryPoints?.find(e => e.entryPointType === "video")?.uri || "";

  const tz = process.env.TIMEZONE || "Europe/Prague";
  const startStr = new Date(start).toLocaleString("cs-CZ", { timeZone: tz });
  const endStr = end ? new Date(end).toLocaleTimeString("cs-CZ", { timeZone: tz, hour: "2-digit", minute: "2-digit" }) : "";
  const attendeeList = attendees.map(a => `${a.name} (${a.email})${a.organizer ? " - organizátor" : ""}`).join(", ") || "neznámo";

  const contextSection = userContext
    ? `\n- Kontext od uživatele: ${userContext}`
    : "";

  const prompt = `Připrav strukturovaný dokument pro přípravu na schůzku.

Metadata schůzky:
- Název: ${eventTitle}
- Datum a čas: ${startStr}${endStr ? ` – ${endStr}` : ""}
- Místo: ${location || (hasGMeet ? `Online (Google Meet)${meetLink ? `: ${meetLink}` : ""}` : "Osobně")}
- Účastníci: ${attendeeList}
- Popis z kalendáře: ${description || "žádný"}${contextSection}

Instrukce:
1. Prohledej know-how-vault (složky: docs, events, strategy, product, pitch, go-to-market) a najdi relevantní kontext pro toto téma a tyto účastníky.
2. Vytvoř dokument v tomto formátu:

# Příprava: ${eventTitle}

## Metadata
- Datum: [datum a čas]
- Místo: [místo/formát]
- Účastníci: [seznam]

## Kontext
[Co víme o tématu a účastnících z know-how-vault]

## Navrhovaná agenda
1. [3-7 bodů]

## Klíčové body k diskuzi
- [konkrétní otázky a témata]

## Přípravné poznámky
- [co si připravit, co prostudovat]`;

  const u = getUser(userId);
  if (!u) return null;
  return await askClaude(config, Number(userId), prompt, u).catch(e => `Chyba přípravy: ${e.message}`);
}

async function generateAndSendMeetingPrep(config, chatIdStr, eventId) {
  try {
    const meetingState = await loadMeetingState();
    const mtg = meetingState[eventId];
    if (!mtg) {
      await sendMessage(config.token, Number(chatIdStr), "Schůzka nenalezena ve stavu.", config.httpTimeoutMs);
      return;
    }

    // Fetch full event from calendar
    const calId = await getUserCalendarId(chatIdStr);
    if (!calId) {
      await sendMessage(config.token, Number(chatIdStr), "Kalendář není nastaven. Použij /cal setup email@gmail.com", config.httpTimeoutMs);
      return;
    }
    const calendar = await getGCalClient();
    const eventRes = await calendar.events.get({ calendarId: calId, eventId, conferenceDataVersion: 1 });
    const event = eventRes.data;

    // Generate prep with user context
    const prepContent = await generateMeetingPrep(event, chatIdStr, config, mtg.userContext);
    if (!prepContent) {
      await sendMessage(config.token, Number(chatIdStr), "Nepodařilo se vygenerovat přípravu.", config.httpTimeoutMs);
      return;
    }

    // Create event folder and save prep
    const folderPath = mtg.folderPath || path.join(EVENTS_DIR, `${new Date(mtg.startTime).toISOString().slice(0, 10)}-${slugify(mtg.title)}`);
    const prepPath = path.join(folderPath, "preparation.md");
    await fs.mkdir(folderPath, { recursive: true });
    await fs.writeFile(prepPath, prepContent, "utf8");
    log(`Meeting prep saved: ${prepPath}`);

    // Update meeting state
    mtg.prepDocPath = prepPath;
    mtg.folderPath = folderPath;
    mtg.prepStatus = "draft";
    await saveMeetingState(meetingState);

    // Store in pending prep for iteration
    pendingMeetingPrep.set(chatIdStr, { eventId, prepContent, folderPath });

    // Send preview
    const preview = prepContent.length > 3500 ? prepContent.slice(0, 3500) + "\n\n..." : prepContent;
    await sendMessage(config.token, Number(chatIdStr), preview, config.httpTimeoutMs);

    // Send action buttons
    await callTelegram(config.token, "sendMessage", {
      chat_id: Number(chatIdStr),
      text: "Co dál s přípravou?",
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Poslat emailem", callback_data: `mtgprep:email:${eventId}` },
            { text: "Přidat do kalendáře", callback_data: `mtgprep:addcal:${eventId}` },
          ],
          [
            { text: "Upravit v chatu", callback_data: `mtgprep:edit:${eventId}` },
            { text: "Hotovo — distribuovat", callback_data: `mtgprep:confirm:${eventId}` },
          ],
        ],
      },
    }, config.httpTimeoutMs);
  } catch (err) {
    log(`generateAndSendMeetingPrep error: ${err?.message || err}`);
    await sendMessage(config.token, Number(chatIdStr), `Chyba při generování přípravy: ${err?.message || err}`, config.httpTimeoutMs);
  }
}

async function handleMeetingPrepCallback(config, cq, fromIdStr) {
  const parts = (cq.data || "").split(":");
  const subAction = parts[1];
  const eventId = parts[2];

  await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id }, config.httpTimeoutMs).catch(() => {});

  if (subAction === "skip") {
    const meetingState = await loadMeetingState();
    if (meetingState[eventId]) {
      meetingState[eventId].prepStatus = "skipped";
      await saveMeetingState(meetingState);
    }
    await callTelegram(config.token, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: cq.message.text + "\n\n(přeskočeno)",
    }, config.httpTimeoutMs).catch(() => {});
    return;
  }

  if (subAction === "context") {
    pendingMeetingPrep.set(fromIdStr, { eventId, stage: "awaiting_context" });
    await callTelegram(config.token, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: cq.message.text + "\n\n✏️ Čekám na téma...",
    }, config.httpTimeoutMs).catch(() => {});
    await sendMessage(config.token, Number(fromIdStr),
      "Pošli mi téma schůzky — text nebo hlasovku. Na základě toho připravím podklady.",
      config.httpTimeoutMs);
    return;
  }

  if (subAction === "create") {
    // Legacy callback — delegate to unified function
    await callTelegram(config.token, "editMessageText", {
      chat_id: cq.message.chat.id,
      message_id: cq.message.message_id,
      text: cq.message.text + "\n\n⏳ Generuji přípravu...",
    }, config.httpTimeoutMs).catch(() => {});
    await callTelegram(config.token, "sendChatAction", { chat_id: Number(fromIdStr), action: "typing" }, config.httpTimeoutMs).catch(() => {});
    await generateAndSendMeetingPrep(config, fromIdStr, eventId);
    return;
  }

  if (subAction === "addcal") {
    try {
      const meetingState = await loadMeetingState();
      const mtg = meetingState[eventId];
      if (!mtg || !mtg.prepDocPath) {
        await sendMessage(config.token, Number(fromIdStr), "Příprava nenalezena.", config.httpTimeoutMs);
        return;
      }
      const calId = await getUserCalendarId(fromIdStr);
      const calendar = await getGCalClient();
      const eventRes = await calendar.events.get({ calendarId: calId, eventId });
      const existingDesc = eventRes.data.description || "";
      const prepContent = await fs.readFile(mtg.prepDocPath, "utf8");
      const condensed = prepContent.length > 2000 ? prepContent.slice(0, 2000) + "\n..." : prepContent;
      const newDesc = existingDesc ? existingDesc + "\n\n---\n\n" + condensed : condensed;

      await calendar.events.patch({
        calendarId: calId,
        eventId,
        requestBody: { description: newDesc },
      });
      await sendMessage(config.token, Number(fromIdStr), "Příprava přidána do popisu události v kalendáři.", config.httpTimeoutMs);
    } catch (err) {
      await sendMessage(config.token, Number(fromIdStr), `Chyba: ${err?.message || err}`, config.httpTimeoutMs);
    }
    return;
  }

  if (subAction === "edit") {
    pendingMeetingPrep.set(fromIdStr, { ...(pendingMeetingPrep.get(fromIdStr) || {}), eventId, stage: "editing" });
    await sendMessage(config.token, Number(fromIdStr),
      "Napiš mi co chceš změnit nebo doplnit v přípravě. Pošlu ti upravenou verzi.",
      config.httpTimeoutMs);
    return;
  }

  if (subAction === "confirm") {
    try {
      const meetingState = await loadMeetingState();
      const mtg = meetingState[eventId];
      if (!mtg) {
        await sendMessage(config.token, Number(fromIdStr), "Schůzka nenalezena.", config.httpTimeoutMs);
        return;
      }

      // Distribute to workspace team members who are attendees
      const calMappings = await loadGCalCalendars();
      const emailToChat = {};
      for (const [chatIdStr, calEmail] of Object.entries(calMappings)) {
        emailToChat[calEmail.toLowerCase()] = chatIdStr;
      }

      const prepContent = await fs.readFile(mtg.prepDocPath, "utf8");
      const preview = prepContent.length > 3000 ? prepContent.slice(0, 3000) + "\n\n..." : prepContent;
      let distributedCount = 0;

      for (const attendeeEmail of (mtg.attendees || [])) {
        const attendeeChatId = emailToChat[attendeeEmail.toLowerCase()];
        if (!attendeeChatId || attendeeChatId === fromIdStr) continue;
        const attendeeUser = getUser(attendeeChatId);
        if (!attendeeUser || attendeeUser.status !== "approved") continue;

        await sendMessage(config.token, Number(attendeeChatId),
          `Příprava na schůzku "${mtg.title}":\n\n${preview}`,
          config.httpTimeoutMs).catch(() => {});
        distributedCount++;
      }

      mtg.prepStatus = "distributed";
      await saveMeetingState(meetingState);
      pendingMeetingPrep.delete(fromIdStr);

      const msg = distributedCount > 0
        ? `Příprava potvrzena a distribuována ${distributedCount} účastníkům.`
        : "Příprava potvrzena. Žádní další účastníci z workspace nebyli nalezeni.";
      await sendMessage(config.token, Number(fromIdStr), msg, config.httpTimeoutMs);
    } catch (err) {
      await sendMessage(config.token, Number(fromIdStr), `Chyba distribuce: ${err?.message || err}`, config.httpTimeoutMs);
    }
    return;
  }

  if (subAction === "email") {
    try {
      const meetingState = await loadMeetingState();
      const mtg = meetingState[eventId];
      if (!mtg || !mtg.prepDocPath) {
        await sendMessage(config.token, Number(fromIdStr), "Příprava nenalezena.", config.httpTimeoutMs);
        return;
      }
      const senderEmail = process.env.GMAIL_SENDER_EMAIL || await getUserCalendarId(fromIdStr);
      if (!senderEmail) {
        await sendMessage(config.token, Number(fromIdStr), "Není nastaven email pro odesílání (GMAIL_SENDER_EMAIL nebo /cal setup).", config.httpTimeoutMs);
        return;
      }
      const recipientEmails = (mtg.attendees || []).filter(e => e !== senderEmail);
      if (recipientEmails.length === 0) {
        await sendMessage(config.token, Number(fromIdStr), "Žádní příjemci (účastníci) k odeslání.", config.httpTimeoutMs);
        return;
      }
      const prepContent = await fs.readFile(mtg.prepDocPath, "utf8");
      await sendMeetingEmail(senderEmail, recipientEmails, `Příprava: ${mtg.title}`, prepContent);
      mtg.prepStatus = "sent_to_host";
      await saveMeetingState(meetingState);
      await sendMessage(config.token, Number(fromIdStr), `Email odeslán na: ${recipientEmails.join(", ")}`, config.httpTimeoutMs);
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg.includes("domain-wide delegation") || msg.includes("unauthorized") || msg.includes("access_denied")) {
        await sendMessage(config.token, Number(fromIdStr),
          "Gmail API není nakonfigurován. Potřeba:\n1. Povolit Gmail API v Google Cloud Console\n2. Nastavit domain-wide delegation v Admin Console\n3. Přidat GMAIL_SENDER_EMAIL do .env",
          config.httpTimeoutMs);
      } else {
        await sendMessage(config.token, Number(fromIdStr), `Chyba odesílání emailu: ${msg}`, config.httpTimeoutMs);
      }
    }
    return;
  }
}

async function handlePostMeetingCallback(config, cq, fromIdStr) {
  await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id }, config.httpTimeoutMs).catch(() => {});
  await sendMessage(config.token, Number(fromIdStr), "Post-meeting akce budou implementovány v další fázi.", config.httpTimeoutMs);
}

function startScheduler(config) {
  const tz = process.env.TIMEZONE || "Europe/Prague";
  const reminderTime = process.env.REMINDER_TIME || "08:00";
  const getTzDate = () => new Date(new Date().toLocaleString("en-US", { timeZone: tz }));

  const maybeSendReminders = async () => {
    const tzDate = getTzDate();
    const today = tzDate.toDateString();
    const last = await getReminderDate();
    if (last === today) return; // already sent today
    await setReminderDate(today);
    log(`Morning reminders: ${today}`);
    await sendMorningReminders(config);
    await sendCalendarReminders(config);
  };

  const PREP_GEN_TIME = process.env.PREP_GEN_TIME || "07:00";
  let lastPrepGenDate = "";

  const maybeGenerateScheduledPreps = async () => {
    const tzDate = getTzDate();
    const today = tzDate.toDateString();
    if (lastPrepGenDate === today) return;
    lastPrepGenDate = today;
    log(`Scheduled prep generation check for ${today}`);
    try {
      const meetingState = await loadMeetingState();
      for (const [eventId, mtg] of Object.entries(meetingState)) {
        if (mtg.prepStatus !== "context_provided") continue;
        if (!isEventToday(mtg.startTime)) continue;
        log(`Generating scheduled prep for event: ${mtg.title} (${eventId})`);
        await callTelegram(config.token, "sendChatAction", { chat_id: Number(mtg.userId), action: "typing" }, config.httpTimeoutMs).catch(() => {});
        await sendMessage(config.token, Number(mtg.userId),
          `Schůzka "${mtg.title}" je dnes — generuji přípravu...`,
          config.httpTimeoutMs);
        await generateAndSendMeetingPrep(config, mtg.userId, eventId);
      }
    } catch (err) {
      log(`Scheduled prep generation error: ${err?.message || err}`);
    }
  };

  setInterval(async () => {
    try {
      const tzDate = getTzDate();
      const hhmm = `${String(tzDate.getHours()).padStart(2, "0")}:${String(tzDate.getMinutes()).padStart(2, "0")}`;
      if (hhmm === reminderTime) await maybeSendReminders();
      if (hhmm === PREP_GEN_TIME) await maybeGenerateScheduledPreps();
      await sendPreMeetingAlerts(config);
      await pollCalendarForNewEvents(config);
    } catch (err) {
      log(`Scheduler error: ${err.message}`);
    }
  }, 60000);

  // Catch-up: if bot started after reminder time, send immediately
  setTimeout(async () => {
    try {
      const tzDate = getTzDate();
      const hhmm = `${String(tzDate.getHours()).padStart(2, "0")}:${String(tzDate.getMinutes()).padStart(2, "0")}`;
      if (hhmm >= reminderTime) {
        log(`Catch-up check at ${hhmm} (reminder=${reminderTime})`);
        await maybeSendReminders();
      }
    } catch (err) {
      log(`Catch-up error: ${err.message}`);
    }
  }, 5000);

  log(`Scheduler started. Reminder time: ${reminderTime} (${tz})`);
}

// ─── F2: Meeting transcription ────────────────────────────────────────────────

function isAudioLikeFile(mimeType, fileName) {
  const mime = (mimeType || "").toLowerCase();
  const name = (fileName || "").toLowerCase();
  const audioMimes = ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/x-wav", "audio/aac", "audio/m4a"];
  const audioExts = [".mp3", ".m4a", ".ogg", ".wav", ".mp4", ".aac"];
  return audioMimes.some(m => mime.startsWith(m)) || audioExts.some(e => name.endsWith(e));
}

function getAudioAttachment(message) {
  const doc = message.document;
  if (doc && isAudioLikeFile(doc.mime_type, doc.file_name)) {
    return {
      kind: "document",
      fileId: doc.file_id,
      mimeType: doc.mime_type || "audio/mpeg",
      fileName: doc.file_name || "meeting.mp3",
      fileSize: Number(doc.file_size || 0),
    };
  }

  const audio = message.audio;
  if (audio && (isAudioLikeFile(audio.mime_type, audio.file_name) || audio.file_id)) {
    return {
      kind: "audio",
      fileId: audio.file_id,
      mimeType: audio.mime_type || "audio/mpeg",
      fileName: audio.file_name || "meeting.mp3",
      fileSize: Number(audio.file_size || 0),
    };
  }

  return null;
}

async function uploadToGeminiFiles(buffer, mimeType, filename, geminiKey) {
  const startRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=resumable&key=${geminiKey}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(buffer.length),
        "X-Goog-Upload-Header-Content-Type": mimeType,
      },
      body: JSON.stringify({ file: { display_name: filename } }),
    }
  );
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`Gemini Files start failed: ${txt.slice(0, 300)}`);
  }
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("No upload URL from Gemini Files API");

  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(buffer.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
      "Content-Type": mimeType,
    },
    body: buffer,
  });
  if (!uploadRes.ok) {
    const txt = await uploadRes.text();
    throw new Error(`Gemini Files upload failed: ${txt.slice(0, 300)}`);
  }
  const data = await uploadRes.json();
  return data.file?.uri || data.uri;
}

async function transcribeMeeting(fileUri, mimeType, speakers, geminiKey, prepContext = null) {
  const speakerInfo = speakers
    ? `Mluvčí v nahrávce jsou: ${speakers}.`
    : "Automaticky pojmenuj mluvčí jako Speaker A, Speaker B atd.";
  const contextInfo = prepContext
    ? `\n\nKontext schůzky (přípravný dokument):\n${prepContext.slice(0, 4000)}`
    : "";
  const projectFolders = ROLE_PRESETS.ema_team.folders.join(", ");
  const prompt = `Jsi asistent s přístupem k projektům: ${projectFolders}.\nPřepiš tuto nahrávku. ${speakerInfo}${contextInfo}\nVýstup ve formátu:\n## Summary (3-5 vět)\n## Akční kroky (bullet list, každý s: kdo / co / deadline odhad)\n## Plná transkripce (Speaker A: "...")`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${geminiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { fileData: { mimeType, fileUri } },
            { text: prompt },
          ],
        }],
      }),
    }
  );
  const data = await res.json();
  if (data.error) throw new Error(`Gemini error: ${data.error.message}`);
  return (data.candidates?.[0]?.content?.parts?.find(p => p.text)?.text || "").trim();
}

async function saveMeetingTranscript(markdown, eventFolderPath = null) {
  const dir = eventFolderPath || TRANSCRIPTS_DIR;
  await fs.mkdir(dir, { recursive: true });
  const now = new Date();
  const pad = n => String(n).padStart(2, "0");
  const filename = eventFolderPath
    ? "transcript.md"
    : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}.md`;
  const filepath = path.join(dir, filename);
  await fs.writeFile(filepath, markdown, "utf8");
  return filepath;
}

async function loadTranscriptIntoHistory(chatId, markdown) {
  const history = await loadHistory(String(chatId));
  history.unshift(
    { role: "user", content: "Tady je přepis meetingu:" },
    { role: "assistant", content: markdown }
  );
  await saveHistory(String(chatId), history);
}

async function handleTranscribeCallback(config, cq, fromIdStr) {
  const parts = (cq.data || "").split(":");
  const subAction = parts[1];
  await callTelegram(config.token, "answerCallbackQuery", { callback_query_id: cq.id }, config.httpTimeoutMs).catch(() => {});

  const state = pendingMeetingTranscript.get(fromIdStr);
  if (!state) {
    await sendMessage(config.token, Number(fromIdStr), "Session vypršela, pošli soubor znovu.", config.httpTimeoutMs).catch(() => {});
    return;
  }

  if (subAction === "cancel") {
    pendingMeetingTranscript.delete(fromIdStr);
    log(`Meeting transcript canceled chat_id=${fromIdStr}`);
    await sendMessage(config.token, Number(fromIdStr), "Zrušeno.", config.httpTimeoutMs).catch(() => {});
    return;
  }

  if (subAction === "name") {
    state.stage = "awaiting_speakers";
    await sendMessage(config.token, Number(fromIdStr), "Napiš jména mluvčích oddělená čárkou:", config.httpTimeoutMs).catch(() => {});
    return;
  }

  if (subAction === "event") {
    // Match audio with a calendar event
    const matchedEventId = parts[3];
    state.matchedEventId = matchedEventId;

    // Get attendee names as speakers from the calendar event
    try {
      const calId = await getUserCalendarId(fromIdStr);
      if (calId) {
        const calendar = await getGCalClient();
        const eventRes = await calendar.events.get({ calendarId: calId, eventId: matchedEventId, conferenceDataVersion: 1 });
        const event = eventRes.data;
        const speakerNames = event.attendees?.map(a => a.displayName || a.email.split("@")[0]).join(", ") || null;
        log(`Meeting transcript matched to event: ${event.summary} speakers: ${speakerNames}`);
        void processMeetingTranscript(config, fromIdStr, state, speakerNames);
        return;
      }
    } catch (err) {
      log(`Failed to fetch event for matching: ${err?.message}`);
    }
    // Fallback to auto mode
    void processMeetingTranscript(config, fromIdStr, state, null);
    return;
  }

  if (subAction === "auto") {
    log(`Meeting transcript auto mode chat_id=${fromIdStr}`);
    void processMeetingTranscript(config, fromIdStr, state, null);
  }
}

async function processMeetingTranscript(config, chatIdStr, state, speakers) {
  const geminiKey = process.env.GEMINI_API_KEY;
  const matchedEventId = state.matchedEventId || null;
  pendingMeetingTranscript.delete(chatIdStr);

  await callTelegram(config.token, "sendChatAction", { chat_id: Number(chatIdStr), action: "typing" }, config.httpTimeoutMs).catch(() => {});
  await sendMessage(config.token, Number(chatIdStr), "Zpracovávám nahrávku...", config.httpTimeoutMs).catch(() => {});
  log(`Meeting transcript start chat_id=${chatIdStr} mime=${state.mimeType} file=${state.fileName} event=${matchedEventId || "none"}`);

  try {
    const fileInfo = await callTelegramRaw(config.token, "getFile", { file_id: state.fileId });
    if (!fileInfo?.file_path) throw new Error("Nelze stáhnout soubor z Telegramu");
    const audioBuffer = await downloadTelegramFileBuffer(config.token, fileInfo.file_path);

    // Load prep context if matched to an event
    let prepContext = null;
    let eventFolderPath = null;
    let meetingStateData = null;
    if (matchedEventId) {
      meetingStateData = await loadMeetingState().catch(() => ({}));
      const mtg = meetingStateData[matchedEventId];
      if (mtg?.prepDocPath) {
        prepContext = await fs.readFile(mtg.prepDocPath, "utf8").catch(() => null);
      }
      if (mtg?.folderPath) {
        eventFolderPath = mtg.folderPath;
      }
    }

    const fileUri = await uploadToGeminiFiles(audioBuffer, state.mimeType, state.fileName, geminiKey);
    const markdown = await transcribeMeeting(fileUri, state.mimeType, speakers, geminiKey, prepContext);
    if (!markdown) throw new Error("Gemini returned empty transcript");
    const filepath = await saveMeetingTranscript(markdown, eventFolderPath);

    await loadTranscriptIntoHistory(chatIdStr, markdown);

    const summaryMatch = markdown.match(/## Summary[\s\S]*?(?=\n## |$)/);
    const summary = summaryMatch ? summaryMatch[0].trim() : markdown.slice(0, 800);
    await sendMessage(config.token, Number(chatIdStr), summary, config.httpTimeoutMs);

    const mdBuffer = Buffer.from(markdown, "utf8");
    await sendTelegramDocument(config.token, Number(chatIdStr), mdBuffer, path.basename(filepath), "Plný přepis", config.httpTimeoutMs);
    log(`Meeting transcript done chat_id=${chatIdStr} saved=${filepath}`);

    // If matched to event: update meeting state and distribute to attendees
    if (matchedEventId && meetingStateData) {
      const mtg = meetingStateData[matchedEventId];
      if (mtg) {
        mtg.transcriptPath = filepath;
        mtg.status = "post_meeting";
        await saveMeetingState(meetingStateData);

        // Distribute summary to workspace attendees
        const calMappings = await loadGCalCalendars();
        const emailToChat = {};
        for (const [cid, calEmail] of Object.entries(calMappings)) {
          emailToChat[calEmail.toLowerCase()] = cid;
        }

        let distributedCount = 0;
        for (const attendeeEmail of (mtg.attendees || [])) {
          const attendeeChatId = emailToChat[attendeeEmail.toLowerCase()];
          if (!attendeeChatId || attendeeChatId === chatIdStr) continue;
          const attendeeUser = getUser(attendeeChatId);
          if (!attendeeUser || attendeeUser.status !== "approved") continue;
          await sendMessage(config.token, Number(attendeeChatId),
            `Zápis ze schůzky "${mtg.title}":\n\n${summary}`,
            config.httpTimeoutMs).catch(() => {});
          distributedCount++;
        }

        if (distributedCount > 0) {
          await sendMessage(config.token, Number(chatIdStr),
            `Zápis distribuován ${distributedCount} účastníkům.`,
            config.httpTimeoutMs).catch(() => {});
        }
      }
    }
  } catch (err) {
    const errorText = String(err?.message || err);
    log(`Meeting transcript failed chat_id=${chatIdStr}: ${errorText}`);
    if (isTelegramCloudFileTooBigError(errorText)) {
      await sendMessage(
        config.token,
        Number(chatIdStr),
        `Přepis selhal: soubor je příliš velký pro Telegram cloud API limit (${TELEGRAM_DOWNLOAD_LIMIT_MB} MB).\n\nPro velké soubory je potřeba Local Bot API server (TELEGRAM_API_BASE_URL + TELEGRAM_LOCAL_MODE=true).`,
        config.httpTimeoutMs
      ).catch(() => {});
      return;
    }
    await sendMessage(config.token, Number(chatIdStr), `Přepis selhal: ${errorText}`, config.httpTimeoutMs).catch(() => {});
  }
}

// ─── F3: Google Calendar (Service Account) ───────────────────────────────────

let _google = null;
async function requireGoogle() {
  if (_google) return _google;
  try {
    const mod = await import("googleapis");
    _google = mod.google;
    return _google;
  } catch {
    throw new Error("googleapis module not found — run: npm install googleapis");
  }
}

async function loadGCalCalendars() {
  try {
    return JSON.parse(await fs.readFile(GCAL_CALENDARS_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function saveGCalCalendars(data) {
  await backupDataFile(GCAL_CALENDARS_FILE, "gcal-calendars");
  await fs.mkdir(path.dirname(GCAL_CALENDARS_FILE), { recursive: true });
  await fs.writeFile(GCAL_CALENDARS_FILE, JSON.stringify(data, null, 2), "utf8");
}

async function getUserCalendarId(userId) {
  const cals = await loadGCalCalendars();
  return cals[String(userId)] || null;
}

let _gcalClient = null;
async function getGCalClient() {
  if (_gcalClient) return _gcalClient;
  const saExists = await fs.access(GCAL_SA_FILE).then(() => true).catch(() => false);
  if (!saExists) throw new Error("gcal-service-account.json not found");
  const g = await requireGoogle();
  const auth = new g.auth.GoogleAuth({
    keyFile: GCAL_SA_FILE,
    scopes: ["https://www.googleapis.com/auth/calendar"],
  });
  const authClient = await auth.getClient();
  _gcalClient = g.calendar({ version: "v3", auth: authClient });
  return _gcalClient;
}

const _gmailClients = {};
async function getGmailClient(impersonateEmail) {
  if (_gmailClients[impersonateEmail]) return _gmailClients[impersonateEmail];
  const saExists = await fs.access(GCAL_SA_FILE).then(() => true).catch(() => false);
  if (!saExists) throw new Error("gcal-service-account.json not found");
  const g = await requireGoogle();
  const auth = new g.auth.GoogleAuth({
    keyFile: GCAL_SA_FILE,
    scopes: ["https://www.googleapis.com/auth/gmail.send"],
    clientOptions: { subject: impersonateEmail },
  });
  const authClient = await auth.getClient();
  _gmailClients[impersonateEmail] = g.gmail({ version: "v1", auth: authClient });
  return _gmailClients[impersonateEmail];
}

async function sendMeetingEmail(fromEmail, toEmails, subject, body) {
  const gmail = await getGmailClient(fromEmail);
  const to = Array.isArray(toEmails) ? toEmails.join(", ") : toEmails;
  const raw = [
    `From: ${fromEmail}`,
    `To: ${to}`,
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    `Content-Type: text/plain; charset=UTF-8`,
    ``,
    body,
  ].join("\r\n");
  const encodedMessage = Buffer.from(raw).toString("base64url");
  await gmail.users.messages.send({
    userId: "me",
    requestBody: { raw: encodedMessage },
  });
}

async function getTodayEvents(userId) {
  const calId = await getUserCalendarId(userId);
  if (!calId) return null;
  const calendar = await getGCalClient();
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const res = await calendar.events.list({
    calendarId: calId,
    timeMin: startOfDay.toISOString(),
    timeMax: endOfDay.toISOString(),
    singleEvents: true,
    orderBy: "startTime",
    conferenceDataVersion: 1,
  });
  return res.data.items || [];
}

async function getNextEvent(userId) {
  const calId = await getUserCalendarId(userId);
  if (!calId) return null;
  const calendar = await getGCalClient();
  const res = await calendar.events.list({
    calendarId: calId,
    timeMin: new Date().toISOString(),
    maxResults: 1,
    singleEvents: true,
    orderBy: "startTime",
    conferenceDataVersion: 1,
  });
  return res.data.items?.[0] || null;
}

async function createCalendarEvent(userId, summary, startIso, endIso, description) {
  const calId = await getUserCalendarId(userId);
  if (!calId) throw new Error("Kalendář není nastaven — použij /cal setup email@gmail.com");
  const tz = process.env.TIMEZONE || "Europe/Prague";
  const startDate = new Date(startIso);
  const endDate = new Date(endIso);
  if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime())) {
    throw new Error(`Neplatný datum/čas události (start=${startIso}, end=${endIso})`);
  }
  if (endDate <= startDate) {
    throw new Error("Konec události musí být později než začátek.");
  }
  const now = new Date();
  if (startDate.getTime() < now.getTime() - 5 * 60 * 1000) {
    throw new Error(`Událost je v minulosti (${startIso}). Zkus zadat dnešní nebo budoucí čas.`);
  }

  const calendar = await getGCalClient();
  const res = await calendar.events.insert({
    calendarId: calId,
    requestBody: {
      summary,
      description: description || "",
      start: { dateTime: startIso, timeZone: tz },
      end: { dateTime: endIso, timeZone: tz },
    },
  });
  return res.data;
}

function formatCalEvent(event) {
  const start = event.start?.dateTime || event.start?.date;
  const startDate = new Date(start);
  const time = event.start?.dateTime
    ? startDate.toLocaleTimeString("cs-CZ", { hour: "2-digit", minute: "2-digit" })
    : "Celý den";
  const attendees = event.attendees?.map(a => a.displayName || a.email).join(", ") || "";
  return `${time} — ${event.summary || "(bez názvu)"}${attendees ? ` (${attendees})` : ""}`;
}

async function buildMeetingPrep(event, userId, config) {
  const eventTitle = event.summary || "meeting";
  const attendees = event.attendees?.map(a => a.displayName || a.email).join(", ") || "neznámo";
  const start = event.start?.dateTime || event.start?.date;
  const prompt = `Připrav mě na schůzku: "${eventTitle}" (${new Date(start).toLocaleString("cs-CZ")}) s účastníky: ${attendees}. Prohledej know-how-vault a relevantní projektové složky pro kontext.`;
  const u = getUser(userId);
  if (!u) return `Schůzka: ${eventTitle}\nÚčastníci: ${attendees}`;
  return await askClaude(config, Number(userId), prompt, u).catch(e => `Chyba přípravy: ${e.message}`);
}

async function handleCalCommand(config, chatId, args, user) {
  const chatIdStr = String(chatId);
  const subCmd = args[0] || "";

  const saExists = await fs.access(GCAL_SA_FILE).then(() => true).catch(() => false);
  if (!saExists) {
    return sendMessage(config.token, chatId,
      `Google Calendar není nakonfigurován (chybí ${GCAL_SA_FILE}).`,
      config.httpTimeoutMs);
  }

  if (subCmd === "setup") {
    const email = args[1];
    if (!email || !email.includes("@")) {
      return sendMessage(config.token, chatId,
        "Použití: /cal setup vas@gmail.com\n\nNejdříve sdílej svůj Google Calendar s emailem service accountu s oprávněním 'Dělat změny v událostech'.",
        config.httpTimeoutMs);
    }
    const cals = await loadGCalCalendars();
    cals[chatIdStr] = email;
    await saveGCalCalendars(cals);
    return sendMessage(config.token, chatId, `✅ Kalendář nastaven: ${email}`, config.httpTimeoutMs);
  }

  try {
    const calId = await getUserCalendarId(chatIdStr);
    if (!calId) {
      return sendMessage(config.token, chatId,
        "Nejdříve nastav svůj kalendář:\n/cal setup vas@gmail.com\n\nA sdílej Google Calendar s emailem service accountu (oprávnění: Dělat změny v událostech).",
        config.httpTimeoutMs);
    }

    if (!subCmd || subCmd === "today") {
      const events = await getTodayEvents(chatIdStr);
      if (!events || events.length === 0) return sendMessage(config.token, chatId, "Dnes žádné schůzky.", config.httpTimeoutMs);
      return sendMessage(config.token, chatId, `Dnešní schůzky:\n${events.map(formatCalEvent).join("\n")}`, config.httpTimeoutMs);
    }

    if (subCmd === "tomorrow") {
      const calendar = await getGCalClient();
      const now = new Date();
      const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const dayAfter = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
      const res = await calendar.events.list({
        calendarId: calId,
        timeMin: tomorrow.toISOString(),
        timeMax: dayAfter.toISOString(),
        singleEvents: true,
        orderBy: "startTime",
        conferenceDataVersion: 1,
      });
      const events = res.data.items || [];
      if (events.length === 0) return sendMessage(config.token, chatId, "Zítra žádné schůzky.", config.httpTimeoutMs);
      return sendMessage(config.token, chatId, `Zítřejší schůzky:\n${events.map(formatCalEvent).join("\n")}`, config.httpTimeoutMs);
    }

    if (subCmd === "next") {
      const event = await getNextEvent(chatIdStr);
      if (!event) return sendMessage(config.token, chatId, "Žádná nadcházející schůzka.", config.httpTimeoutMs);
      return sendMessage(config.token, chatId, `Nejbližší schůzka:\n${formatCalEvent(event)}`, config.httpTimeoutMs);
    }

    if (subCmd === "prep") {
      const event = await getNextEvent(chatIdStr);
      if (!event) return sendMessage(config.token, chatId, "Žádná nadcházející schůzka.", config.httpTimeoutMs);
      await callTelegram(config.token, "sendChatAction", { chat_id: chatId, action: "typing" }, config.httpTimeoutMs).catch(() => {});
      const prep = await buildMeetingPrep(event, chatIdStr, config);
      return sendMessage(config.token, chatId, prep, config.httpTimeoutMs);
    }

    return sendMessage(config.token, chatId, "Použití: /cal | /cal tomorrow | /cal next | /cal prep | /cal setup email@gmail.com", config.httpTimeoutMs);
  } catch (e) {
    const msg = String(e?.message || e);
    if (msg.includes("googleapis module not found")) {
      return sendMessage(config.token, chatId, "Calendar backend není plně nainstalovaný na serveru. Spusť na serveru: npm install", config.httpTimeoutMs);
    }
    return sendMessage(config.token, chatId, `Calendar chyba: ${msg}`, config.httpTimeoutMs);
  }
}

async function sendCalendarReminders(config) {
  const saExists = await fs.access(GCAL_SA_FILE).then(() => true).catch(() => false);
  if (!saExists) return;
  for (const [chatIdStr, u] of Object.entries(usersCache)) {
    if (u.status !== "approved") continue;
    try {
      const events = await getTodayEvents(chatIdStr);
      if (!events || events.length === 0) continue;
      await sendMessage(config.token, Number(chatIdStr),
        `Dnešní schůzky v kalendáři:\n${events.map(formatCalEvent).join("\n")}`,
        config.httpTimeoutMs).catch(() => {});
    } catch {} // user might not have calendar set up
  }
}

async function sendPreMeetingAlerts(config) {
  const saExists = await fs.access(GCAL_SA_FILE).then(() => true).catch(() => false);
  if (!saExists) return;
  const now = new Date();
  for (const [chatIdStr, u] of Object.entries(usersCache)) {
    if (u.status !== "approved") continue;
    const calId = await getUserCalendarId(chatIdStr).catch(() => null);
    if (!calId) continue;
    try {
      const calendar = await getGCalClient();
      const res = await calendar.events.list({
        calendarId: calId,
        timeMin: now.toISOString(),
        timeMax: new Date(now.getTime() + 35 * 60000).toISOString(),
        singleEvents: true,
        orderBy: "startTime",
        conferenceDataVersion: 1,
      });
      for (const event of (res.data.items || [])) {
        const start = new Date(event.start?.dateTime || event.start?.date);
        const diffMin = (start - now) / 60000;

        // 30-min alert
        if (diffMin >= 28 && diffMin <= 32) {
          const alertKey = `${event.id}:${start.toDateString()}:30`;
          if (sentCalAlerts.has(alertKey)) continue;
          sentCalAlerts.add(alertKey);
          const attendees = event.attendees?.map(a => a.displayName || a.email).join(", ") || "";
          await sendMessage(config.token, Number(chatIdStr),
            `⏰ Za 30 min: ${event.summary || "(meeting)"}${attendees ? ` s ${attendees}` : ""}`,
            config.httpTimeoutMs).catch(() => {});
        }

        // 5-min alert with smart context
        if (diffMin >= 3 && diffMin <= 7) {
          const alertKey = `${event.id}:${start.toDateString()}:5`;
          if (sentCalAlerts.has(alertKey)) continue;
          sentCalAlerts.add(alertKey);

          const hasGMeet = !!(event.conferenceData?.entryPoints?.some(e => e.entryPointType === "video"));
          const meetLink = event.conferenceData?.entryPoints?.find(e => e.entryPointType === "video")?.uri || "";

          let alertText;
          if (hasGMeet) {
            alertText = `Za 5 min: ${event.summary || "(meeting)"}${meetLink ? `\n${meetLink}` : ""}`;
          } else {
            alertText = `Za 5 min: ${event.summary || "(meeting)"}\nNezapomeň zapnout nahrávání hlasu!`;
          }

          // Check if prep exists
          const meetingState = await loadMeetingState().catch(() => ({}));
          if (meetingState[event.id]?.prepDocPath) {
            alertText += "\nPříprava je k dispozici.";
          }

          await sendMessage(config.token, Number(chatIdStr), alertText, config.httpTimeoutMs).catch(() => {});
        }
      }
    } catch {} // skip users without calendar
  }
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
