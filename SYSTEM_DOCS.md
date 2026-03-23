# Claude Terminal — Systémová dokumentace

> **Shrnutí jednou větou:** Always-on AI asistent běžící 24/7 na VPS serveru, ovládaný přes Telegram z telefonu, s přístupem ke všem projektům, souborům a nástrojům.

*Poslední update: 2026-02-23*

---

## Obsah

1. [Co to je](#co-to-je)
2. [Architektura](#architektura)
3. [Nástroje (co agent umí)](#nástroje)
4. [Telegram příkazy](#telegram-příkazy)
5. [Inline tlačítka](#inline-tlačítka)
6. [Uživatelský systém a role](#uživatelský-systém)
7. [Scheduler — automatické akce](#scheduler)
8. [Dostupné projekty a složky](#dostupné-projekty)
9. [Infrastruktura](#infrastruktura)
10. [Co kde je uloženo](#co-kde-je-uloženo)
11. [Co ještě není — Roadmapa](#roadmapa)

---

## Co to je

Claude Terminal je osobní AI asistent na míru. Funguje jako prodloužení tvé mysli — dostupný odkudkoliv přes Telegram, má přístup ke všem projektům, umí číst a psát soubory, spouštět příkazy, prohledávat web, spravovat kalendář a todo seznam.

Není to jen chatbot. Je to agent s nástroji, který může skutečně jednat.

```
┌───────────────────────────────────────────────────────────┐
│  Uživatel (Telegram, telefon)                             │
│         │                                                 │
│         ▼                                                 │
│  VPS Server (Hetzner, 24/7)                               │
│  ┌─────────────────────────────────────────────────────┐  │
│  │  bot.mjs — Telegram polling + orchestrace          │  │
│  │                                                     │  │
│  │  Claude Sonnet (Anthropic API)                      │  │
│  │       ↕ tools                                       │  │
│  │  bash | read_file | write_file | list_dir           │  │
│  │  gemini_research | send_file                        │  │
│  │  create_calendar_event                              │  │
│  └─────────────────────────────────────────────────────┘  │
│         │                                                 │
│         ▼                                                 │
│  /root/projects/ (Syncthing sync z MacBooku)              │
│  Google Calendar API                                      │
│  Gemini API (voice + web search + image gen)              │
└───────────────────────────────────────────────────────────┘
```

---

## Architektura

| Komponenta | Řešení |
|------------|--------|
| **Server** | Hetzner CX22, 89.167.80.25, Helsinki, 24/7 |
| **Process management** | pm2 (auto-restart po pádu i rebootu) |
| **LLM mozek** | Claude Sonnet (Anthropic API) |
| **Interface** | Telegram bot (long polling) |
| **Web search** | Gemini 2.0 Flash s Google Search grounding |
| **Voice / transcription** | Gemini API |
| **Image generation** | Gemini Imagen |
| **Kalendář** | Google Calendar API (service account) |
| **Sync dat** | Syncthing — MacBook ↔ VPS realtime (~2-5s latence) |
| **Health check** | HTTP endpoint :3000 → UptimeRobot monitoring |

---

## Nástroje

Toto jsou schopnosti, které agent aktivně používá při zodpovídání dotazů.

### 🖥️ bash
Spustí libovolný bash příkaz na serveru.
- Pracovní adresář: `/root/projects`
- Může spustit skripty, git příkazy, node, python, curl, atd.
- Plný přístup k filesystému projektů
- Lze specifikovat `cwd` (pracovní složku)

```
"Spusť npm install v Personal-Brand-Kluz"
"Kolik souborů je v know-how-vault?"
"Udělej git status v claude-terminal"
```

### 📄 read_file
Přečte obsah souboru.
- Absolutní nebo relativní cesta k `/root/projects`
- Podporuje všechny textové formáty (.md, .json, .mjs, .ts, .py, .txt...)

```
"Přečti AGENT.md z Personal-Brand-Kluz"
"Co je v mém know-how-vault o strategii?"
```

### ✍️ write_file
Vytvoří nebo přepíše soubor.
- Zapisuje kamkoliv v rámci projektů
- Vytváří adresáře automaticky

```
"Vytvoř draft postu do Personal-Brand-Kluz/drafts/"
"Aktualizuj tento dokument"
"Ulož poznámky ze schůzky"
```

### 📁 list_dir
Vypíše obsah složky.
- Zobrazí soubory a podsložky
- Bez parametru ukáže root projekty

```
"Co je v mých projektech?"
"Ukaž obsah Skola/"
```

### 🔍 gemini_research
Prohledá web přes Gemini s Google Search groundingem.
- 1–5 otázek najednou
- Vrátí aktuální fakta, novinky, statistiky s citacemi
- Ideální pro: aktuální AI news, fakta, research

```
"Co se děje s OpenAI tento týden?"
"Jaké jsou aktuální ceny Hetzner serverů?"
"Najdi statistiky o adopci AI ve firmách"
```

### 📤 send_file
Pošle soubor přímo do Telegram chatu.
- Funguje pro jakýkoliv soubor v projektech
- Volitelný popisek (caption)

```
"Pošli mi ten markdown dokument"
"Stáhni tento JSON soubor"
```

### 📅 create_calendar_event
Vytvoří událost v Google Kalendáři.
- Přijímá přirozený jazyk (převede na ISO 8601)
- Výchozí timezone: Europe/Prague
- Výchozí délka: 1 hodina
- Volitelné: název, čas začátku, čas konce, popis/agenda

```
"Přidej schůzku s Petrem zítra v 10"
"Založ meeting 'Sprint review' v pátek 14:00-15:30 s agendou..."
```

---

## Telegram příkazy

### Běžné příkazy

| Příkaz | Co dělá |
|--------|---------|
| `/start` nebo `/help` | Zobrazí nápovědu a přehled přístupu |
| `/ping` | Ověří že bot běží → odpoví `pong` |
| `/new` | Smaže historii konverzace (nové téma od nuly) |
| `/download <cesta>` | Stáhne soubor ze serveru do Telegramu |
| `/todo` | Zobrazí seznam úkolů |
| `/todo <text>` | Přidá nový úkol |
| `/todo done <id>` | Označí úkol jako hotový |
| `/todo del <id>` | Smaže úkol |
| `/cal` | Dnešní schůzky z Google Kalendáře |
| `/cal tomorrow` | Zítřejší schůzky |
| `/cal next` | Nejbližší nadcházející schůzka |
| `/cal prep` | AI příprava na nejbližší schůzku (agenda, context) |
| `/cal setup email@gmail.com` | Propojí Google Kalendář |
| `/image` | Generuje obrázek přes Gemini Imagen (zadáš prompt) |

### Volná zpráva (bez příkazu)
Spustí agentní smyčku s Claudem:
- Claude přečte celou historii konverzace
- Může volat nástroje opakovaně (max 40 iterací)
- Odpověď rozdělena na více zpráv pokud je dlouhá

**Příklady co zvládne:**
```
"Projdi všechny moje projekty a řekni mi co je kde rozdělaného"
"Přepiš tento dokument a ulož ho"
"Vyhledej aktuální AI novinky a navrhni téma na LinkedIn post"
"Přidej do kalendáře schůzky na příští týden"
"Zkontroluj stav bota v Personal-Brand-Kluz"
"Shrň mi co je v know-how-vault o byznysu"
"Udělej git pull ve všech projektech"
```

### Hlasové zprávy
Bot automaticky přepíše hlas přes Gemini a zpracuje jako text.
- Zobrazí přepis kurzívou
- Pak odpoví na obsah

### Audio soubory (meeting transcription)
Nahrání .mp3/.m4a/.wav souboru → přepis celé schůzky.
- Bot se zeptá, jestli pojmenovat mluvčí
- Výstup: strukturovaný markdown přepis
- Uloženo do `local_data/transcripts/`
- Přepis se načte do kontextu konverzace pro follow-up otázky

### Admin příkazy (pouze admin)

| Příkaz | Co dělá |
|--------|---------|
| `/users` | Seznam všech uživatelů a jejich rolí |
| `/approve <id> <role> [folders]` | Schválí nového uživatele |
| `/deny <id>` | Zamítne přístup |
| `/revoke <id>` | Odvolá přístup existujícímu uživateli |
| `/setfolders <id> <folders...>` | Nastaví povolené složky pro general uživatele |

---

## Inline tlačítka

### Onboarding nového uživatele
Když se někdo neznámý připojí, admin dostane notifikaci s tlačítky:

```
🔔 Žádost o přístup
Jméno: Petr Novák
Chat ID: 123456789

  [✅ EMA tým]    [✅ General]    [❌ Zamítnout]
```

### Todo seznam
Úkoly mají inline tlačítka pro rychlé akce přímo v Telegramu (hotovo / smazat).

---

## Uživatelský systém

Bot podporuje více uživatelů s různými přístupy.

### Role

| Role | Bash | Přístup ke složkám | Zápis |
|------|------|-------------------|-------|
| **admin** | ✅ | vše | vše |
| **ema_team** | ✅ | definované složky EMA projektu | vše v povolených |
| **general** | ❌ | složky přidělené adminem | pouze .md soubory |

### EMA team složky
```
ai-certification-authority/
ema-ai-metodicky-chatbot/
ema-platform/
know-how-vault/docs/
know-how-vault/events/
know-how-vault/archive/
know-how-vault/go-to-market/
know-how-vault/pitch/
know-how-vault/product/
know-how-vault/strategy/
```

### Onboarding flow
1. Neznámý uživatel napíše → bot požádá o jméno
2. Uživatel napíše jméno → admin dostane notifikaci
3. Admin schválí (tlačítkem nebo `/approve`) → uživatel dostane přístup
4. Admin může kdykoliv přístup odvolat (`/revoke`)

---

## Scheduler

Automatické akce bez nutnosti něco psát.

| Čas | Akce |
|-----|------|
| **08:00** (každý den) | Ranní připomínky todo úkolů s termínem |
| **08:00** (každý den) | Přehled dnešních schůzek z Google Kalendáře |
| **30 min před schůzkou** | Alert "Za 30 min: [název schůzky]" |
| **při startu bota** | Catch-up — pokud bot startoval po 08:00, pošle připomínky ihned |

Konfigurace v `.env`:
```
REMINDER_TIME=08:00
TIMEZONE=Europe/Prague
```

---

## Dostupné projekty

Všechny tyto složky jsou dostupné přes Syncthing sync (realtime z MacBooku):

| Složka | Co obsahuje |
|--------|------------|
| `Personal-Brand-Kluz/` | Content autopilot, drafty, LinkedIn/X posting |
| `know-how-vault/` | Business knowledge base, strategie, pitch, produkty |
| `EMAai/` | EMA AI projekty |
| `ema-platform/` | EMA platforma kód |
| `ema-ai-metodicky-chatbot/` | Metodický chatbot |
| `ai-certification-authority/` | AI certifikační autorita |
| `Skola/` | Školní projekty |
| `Dodavatele_CRM/` | CRM dodavatelů |
| `meeting-insights/` | Insighty ze schůzek |
| `cv-analyzer/` | Analyzátor CV |
| `claude-terminal/` | Tento projekt (bot sám) |
| `market-research-lovable/` | Market research |
| `Special-ed-company/` | Special education company projekt |
| `medical/` | Medicínské projekty |
| `resources/` | Sdílené zdroje |
| `project-docs/` | Projektová dokumentace |

---

## Infrastruktura

### Server
```
Provider:  Hetzner Cloud
Server:    CX22 (2 vCPU, 4 GB RAM, 40 GB disk)
IP:        89.167.80.25
Location:  Helsinki
Cena:      ~5-6 EUR/měsíc
OS:        Ubuntu 22.04 LTS
```

### Process management
```bash
pm2 start scripts/bot.mjs --name claude-terminal
pm2 save       # přežije reboot
pm2 logs       # živý log
pm2 restart claude-terminal
```

### Deploy (z MacBooku)
```bash
./deploy.sh    # jeden příkaz: rsync kódu + pm2 restart
```

### Health check
```
URL:     http://89.167.80.25:3000/
Output:  {"status":"ok","uptime":...,"started":"..."}
Monitor: UptimeRobot (ping každých 5 min, alert na email)
```

### Syncthing
- Realtime sync projektových složek MacBook ↔ VPS
- Latence: ~2-5 sekund
- Syncuje se: všechny projektové složky
- Nesyncuje se: `node_modules/`, `.git/`, `dist/`, venv složky

---

## Co kde je uloženo

```
claude-terminal/
│
├── scripts/
│   └── bot.mjs                ← Celý bot (jeden soubor ~1800 řádků)
│
├── local_data/
│   ├── state.json             ← last_update_id pro Telegram polling
│   ├── bot.lock               ← Zámek (jedna instance bota)
│   ├── users.json             ← Uživatelé, role, přístupy
│   ├── todos.json             ← Todo seznam (per user, per chat_id)
│   ├── history/
│   │   └── {chat_id}.json     ← Konverzační historie per uživatel
│   ├── transcripts/
│   │   └── YYYY-MM-DD-*.md    ← Přepisy meetingů
│   ├── gcal-service-account.json  ← Google Calendar service account klíč
│   ├── gcal-calendars.json    ← Mapování chat_id → Google Calendar email
│   └── last-reminder-date.txt ← Kdy byly naposledy odeslány ranní připomínky
│
├── PLAN.md                    ← Plán rozvoje systému (fáze 0–7)
├── SYSTEM_DOCS.md             ← Tato dokumentace
├── .env                       ← API klíče a konfigurace
├── .env.example               ← Šablona .env
├── package.json               ← Node.js závislosti
├── start.sh                   ← Spuštění lokálně
└── deploy.sh                  ← Deploy na server (rsync + pm2 restart)
```

### Environment variables (.env)

| Proměnná | Popis |
|----------|-------|
| `TELEGRAM_BOT_TOKEN` | Token Telegram bota |
| `ANTHROPIC_API_KEY` | Claude API klíč |
| `GEMINI_API_KEY` | Gemini API (voice, search, image gen) |
| `ADMIN_CHAT_ID` | Telegram chat_id admina (Jan) |
| `WORKSPACE_ROOT` | Kořenová složka projektů (`/root/projects`) |
| `CLAUDE_MODEL` | Model (`sonnet` / `opus` / `haiku`) |
| `HEALTH_PORT` | Port health endpointu (default: 3000) |
| `REMINDER_TIME` | Čas ranních připomínek (default: 08:00) |
| `TIMEZONE` | Časová zóna (default: Europe/Prague) |

---

## Roadmapa

Co ještě není, ale je naplánováno:

| Fáze | Co | Priorita |
|------|----|----------|
| **Fáze 2** | Stabilizace — watchdog, lepší error recovery | ✅ z části hotovo |
| **Fáze 3** | Týmové použití — více uživatelů, sdílené firemní data | ✅ z části hotovo (role systém) |
| **Fáze 4** | Mobilní produktivita — `/brief`, `/focus`, quick commands | ⏳ |
| **Fáze 5** | Pokročilá sync — realtime DB místo souborů pro kritická data | ⏳ |
| **Fáze 6** | Computer-use agent — Mac mini M4 jako execution node (browser automation, GUI) | ⏳ |
| **Fáze 7** | Multi-agent / Firma — každý zaměstnanec má vlastního agenta, agenti komunikují | ⏳ |

### Co konkrétně chybí

| Funkce | Stav |
|--------|------|
| Proactive notifications (bot sám napíše když najde důležitou news) | ⏳ |
| Reminder systém (připomenutí todo v konkrétní čas / datum) | ⏳ |
| Integrace s Notion / Obsidian | ⏳ |
| WhatsApp jako alternativní interface | ⏳ |
| Statistiky využití (kolik dotazů, jaké nástroje, náklady API) | ⏳ |
| CI/CD — automatický deploy po git push | ⏳ |
| Browser automation přes Mac mini | ⏳ |
| Přístup k emailu (Gmail) | ⏳ |
| Přístup k Slack / Teams | ⏳ |
| Vlastní dashboard (webové UI jako záloha k Telegramu) | ⏳ |

---

## Byznys potenciál

Tento setup — osobní AI asistent s vlastním kontextem, přístupem k datům a schopností jednat — je nereprodukovatelný off-the-shelf řešeními. Hodnota je v:

1. **Personalizaci** — agent zná projekty, styl, priority
2. **Akceschopnosti** — skutečně může číst, psát, spouštět, posílat
3. **Always-on** — 24/7 dostupný, nikdy nezapomene
4. **Multi-user** — škálovatelný pro tým nebo klienty
5. **Rozšiřitelnosti** — každý nový tool = nová schopnost

→ Potenciál jako produkt: *"Osobní AI asistent na klíč"* pro jednotlivce, firmy nebo jako white-label SaaS.

---

*Generováno: 2026-02-23*
