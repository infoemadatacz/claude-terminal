# Claude Terminal — System Architecture

> Telegram AI assistant pro EMA AI team. Node.js bot na Hetzner VPS s Claude AI, Google Calendar, Gemini fallbackem a Syncthing sync.

---

## 1. Infrastruktura

### Server
- **Hetzner VPS**: `89.167.80.25` (root access)
- **OS**: Linux
- **Process manager**: PM2 (`pm2 restart claude-terminal`)
- **Kód**: `/opt/claude-terminal/` (deploy target)
- **Data**: `/opt/claude-terminal/local_data/` (persistent, excluded from deploy)
- **Syncthing workspace**: `/root/projects/` (synced with MacBook)
- **Health endpoint**: `http://0.0.0.0:3000/` → `{status, uptime, started}`

### Deployment (deploy.sh)
```
MacBook → rsync → /opt/claude-terminal/ → npm install → pm2 restart
```
- **Excluded from rsync**: `node_modules`, `local_data`, `.env`
- `.env` a `local_data/` zůstávají na serveru a nikdy se nepřepisují

### Syncthing
- **Bidirectional sync**: MacBook (`/Users/jankluz/Projects/`) ↔ Server (`/root/projects/`)
- **Důležité**: `TODOS_FILE` ukazuje na Syncthing cestu `/root/projects/claude-terminal/local_data/todos.json`, NE na `/opt/`

---

## 2. Telegram Integration

### Connection
- **Metoda**: Long polling (NE webhooky)
- **Parametry**: `getUpdates` s timeout 50s, limit 20 msgs/cycle
- **Offset**: trackován v `state.json`
- **API**: `https://api.telegram.org` nebo Local Bot API (`127.0.0.1:8081`)

### Message Handling
- **Max text length**: 4000 znaků (auto-split)
- **File upload**: FormData (dokument, foto)
- **Inline keyboard**: callback buttons pro todo, transcription flow
- **Download limit**: 20 MB (cloud API default)

---

## 3. Autentizace & Role

### Onboarding Flow
```
Neznámý uživatel → Bot se ptá na jméno → Uloží jako "pending"
→ Notifikace adminovi s tlačítky [EMA Team] [General] [Deny]
→ Admin schválí → uživatel je "approved"
```

### Role System (ROLE_PRESETS)

| Vlastnost | Admin | EMA Team | General |
|-----------|-------|----------|---------|
| Folders | `null` (vše) | 10 preset složek | Per-user (admin nastaví) |
| Bash | ✓ | ✓ | ✗ |
| Write | Vše | Vše | Jen `.md` soubory |
| User mgmt | ✓ | ✗ | ✗ |
| Calendar tools | Pokud nastavený | Pokud nastavený | Pokud nastavený |

### EMA Team Folders
```
ai-certification-authority
ema-ai-metodicky-chatbot
ema-platform
know-how-vault/docs
know-how-vault/events
know-how-vault/archive
know-how-vault/go-to-market
know-how-vault/pitch
know-how-vault/product
know-how-vault/strategy
```

### Přístupová kontrola
- `safeResolvePath()`: Zajistí, že cesta je pod `WORKSPACE_ROOT`
- `canAccessPath(user, path, operation)`: Kontroluje roli + povolené složky + write omezení

---

## 4. AI / LLM Layer

### Model Fallback Chain
```
1. Claude Sonnet 4.6 (primární)
   ↓ fail
2. Claude Haiku 4.5 (fallback)
   ↓ fail
3. Gemini 2.5 Flash (text-only, bez tools)
```

### Režimy
| | Fast | Deep |
|--|------|------|
| Max tokens | 1800 | 8096 |
| Max tool iterations | 16 | 40 |
| Přepínání | `/mode fast` | `/mode deep` |

### System Prompt
- **Admin**: Stručné instrukce + styl + productivity
- **EMA Team**: Seznam povolených složek + bash povolení + styl
- **General**: Seznam složek + omezení (.md only, no bash) + styl
- **Kalendář**: Instrukce pro calendar tools se přidávají POUZE pokud má uživatel nastavený kalendář
- **Todo**: Instrukce vždy přítomné (use get_todos, add_todo, etc.)

### History Management
- **Per-user**: `history/{chatId}.json`
- **Max messages**: 80 (pak auto-summarize starších)
- **Max input chars**: 65000 (fit to budget)
- **Summaries**: `history_summaries/{chatId}.txt`
- **Clear**: `/new` command

---

## 5. Tool System (12 tools)

### Filesystem Tools
| Tool | Popis | Role |
|------|-------|------|
| `bash` | Shell příkazy (60s timeout, 5MB buffer) | Admin + EMA |
| `read_file` | Čtení souborů z workspace | Všichni |
| `write_file` | Zápis/vytvoření souborů | Všichni (General: jen .md) |
| `list_dir` | Výpis obsahu adresáře | Všichni |
| `send_file` | Poslat soubor přes Telegram | Všichni |

### AI/Research Tools
| Tool | Popis | Role |
|------|-------|------|
| `gemini_research` | Web search přes Gemini + Google Search grounding | Všichni |

### Calendar Tools (dynamicky filtrované)
| Tool | Popis | Podmínka |
|------|-------|----------|
| `create_calendar_event` | Vytvoření GCal eventu | Jen pokud calendar set up |
| `get_calendar_events` | Dotaz na calendar events | Jen pokud calendar set up |

### Todo Tools
| Tool | Popis | Role |
|------|-------|------|
| `get_todos` | Seznam úkolů uživatele | Všichni |
| `add_todo` | Vytvořit nový úkol | Všichni |
| `complete_todo` | Označit jako hotový | Všichni |
| `delete_todo` | Smazat úkol | Všichni |

### Dynamické filtrování
- General role → odstraní `bash`
- Uživatel bez kalendáře → odstraní `create_calendar_event` + `get_calendar_events`
- Výsledky tools se truncatují na 6000 znaků

### Agentic Tool Loop
```
Claude dostane zprávu + tools
→ Claude vrátí tool_use block(y)
→ Bot provede executeTool() pro každý tool
→ Výsledky se pošlou zpět jako tool_result
→ Claude pokračuje (max 16/40 iterací)
→ Claude vrátí end_turn s textem
```

---

## 6. Google Calendar

### Auth
- **Service account**: `gcal-service-account.json`
- User musí sdílet kalendář se service account emailem (oprávnění "Make changes")

### Setup Flow
```
/cal setup email@gmail.com → uloží do gcal-calendars.json
```

### Operace
- `getTodayEvents()` — eventy na dnešek
- `getNextEvent()` — nejbližší event
- `createCalendarEvent()` — vytvoření eventu (s validací)
- Calendar tools v Claude — AI rozhoduje kdy použít

### Pre-Meeting Alerts
- Každou minutu kontrola dalších 35 minut
- 30 min před meetingem odešle upozornění
- Deduplikace přes `sentCalAlerts` Set

---

## 7. Todo System

### Storage
- **File**: `TODOS_FILE` (env var → Syncthing path)
- **Formát**: `{ [chatId]: [{ id, text, done, due, created }] }`
- **Backup**: Auto-backup před každým zápisem, keep 30 verzí

### Operace
- `/todo` — zobrazí otevřené s inline tlačítky
- `/todo text` — přidá úkol
- `/todo done ID` — splní úkol
- `/todo del ID` — smaže úkol
- Freetext ("přidej mi úkol...") → Claude rozhodne a použije `add_todo` tool

### Morning Reminders
- Čas: `REMINDER_TIME` (07:00)
- Timezone: `TIMEZONE` (Europe/Prague)
- Pošle seznam otevřených úkolů + dnešní kalendář všem approved uživatelům
- Deduplikace přes `last-reminder-date.txt`

---

## 8. Voice & Meeting Transcription

### Voice Messages (krátké)
```
Voice message → Download → Gemini (audio/ogg inline) → Text odpověď v chatu
```

### Meeting Transcription (dlouhé audio soubory)
```
Audio dokument → Inline tlačítka [Name speakers] [Auto] [Cancel]
→ Upload do Gemini Files API (resumable)
→ Gemini transkripce s identifikací mluvčích
→ Výstup:
   ## Summary (3-5 vět)
   ## Action Items (kdo/co/deadline)
   ## Full Transcript (Speaker: "...")
→ Uloží do know-how-vault/meetings/YYYY-MM-DD-HH-MM.md
→ Injektuje do chat history pro follow-up dotazy
```

---

## 9. Bot Commands

### Všichni uživatelé
| Command | Popis |
|---------|-------|
| `/start` | Uvítací zpráva + help |
| `/help` | Seznam příkazů |
| `/todo` | Správa úkolů (list/add/done/del) |
| `/cal` | Kalendář (setup/today/tomorrow) |
| `/mode` | Přepnutí fast/deep |
| `/new` | Smazat historii konverzace |
| `/ping` | Kontrola že bot běží |
| `/rc` | Remote control (Claude Code CLI) |
| `/download <path>` | Stáhnout soubor |
| `/image <prompt>` | Generování obrázků (Gemini) |

### Jen admin
| Command | Popis |
|---------|-------|
| `/users` | Seznam všech uživatelů |
| `/approve <id> [role]` | Schválení uživatele |
| `/deny <id>` | Odmítnutí uživatele |
| `/revoke <id>` | Odebrání přístupu |
| `/setfolders <id> <folders>` | Nastavení přístupu ke složkám |

---

## 10. Data Storage

### Struktura local_data/
```
local_data/
├── state.json                  # Telegram update offset
├── users.json                  # User registry (role, status, folders)
├── chat-modes.json             # Per-chat fast/deep nastavení
├── todos.json                  # Úkoly všech uživatelů
├── gcal-calendars.json         # chat_id → calendar email mapping
├── gcal-service-account.json   # Google SA key file
├── last-reminder-date.txt      # Datum posledního morning reminderu
├── bot.lock                    # Singleton PID lock
├── history/
│   └── {chatId}.json           # Per-user chat history
├── history_summaries/
│   └── {chatId}.txt            # Auto-generated conversation summaries
├── backups/
│   ├── users-YYYY-MM-DD...
│   ├── todos-YYYY-MM-DD...
│   └── ...                     # Auto-backup, keep last 30
└── bot.log                     # Stdout/stderr log
```

### Backup System
- Auto-backup **před každým zápisem** do users.json, todos.json, chat-modes.json, gcal-calendars.json
- Retain: posledních 30 verzí
- Naming: `{label}-YYYY-MM-DDTHH-MM-SS.{ext}`

---

## 11. External Services

| Service | Účel | Auth |
|---------|------|------|
| **Anthropic API** | Claude Sonnet/Haiku/Opus — primární AI | API key |
| **Google Gemini API** | Text fallback, image gen, voice transcription, web research | API key |
| **Google Calendar API** | Event CRUD, free/busy | Service account JSON |
| **Google Search** | Web search grounding přes Gemini | Součást Gemini API |
| **Telegram Bot API** | Messaging, file upload/download | Bot token |

---

## 12. Error Handling & Resilience

### Model Fallbacks
Sonnet → Haiku → Gemini (text-only, bez tools)

### Data Safety
- JSON parse fail → default empty object/array
- Missing files → graceful default
- Auto-backups před každým zápisem
- Singleton lock (bot.lock) zabraňuje duplicitním instancím

### Network
- Telegram calls: 20s timeout + AbortController
- Bash commands: 60s timeout, 5MB max buffer
- Tool results: truncated na 6000 chars

---

## 13. Škálovatelnost — Current State

### Co funguje dobře
- Single-instance Node.js na VPS — dostatečné pro < 50 uživatelů
- Disk-based persistence — jednoduché, spolehlivé, Syncthing-synced
- Model fallback chain — odolnost proti výpadkům API
- Role-based access — bezpečné sdílení workspace

### Limity současné architektury
- **Single process**: Bot běží jako jeden Node.js proces
- **Polling**: Long-polling, ne webhooks (vyšší latence)
- **File-based storage**: JSON soubory, ne databáze
- **Monolith**: Celý bot v jednom 1500+ řádkovém souboru
- **No queue**: Zprávy se zpracovávají sekvenčně per polling cycle

### Co by bylo potřeba pro scale
- Webhook mode místo polling (nižší latence)
- Databáze (SQLite/PostgreSQL) místo JSON souborů
- Message queue pro paralelní zpracování
- Rozdělit bot.mjs na moduly (handler, tools, calendar, todos, transcription)
- Kontejnerizace (Docker) pro snazší deployment
