# Claude Terminal — Plán budování

*Poslední update: 2026-02-23*

---

## 🎯 Cíl systému

Always-on AI asistent dostupný odkudkoliv (primárně z telefonu přes Telegram), který:
- pracuje nad dokumenty a daty v projektech
- orchestruje úkoly
- může sloužit jednotlivci i týmu
- je škálovatelný do firmy
- lze rozšířit o computer-use schopnosti (Mac mini)
- bez přepisování architektury

---

## 📐 Architektura (principy)

### Role jednotlivých nodů

| Node | Role | Kdy |
|------|------|-----|
| **VPS server** | Mozek, infrastruktura, 24/7 bot, orchestrace, data | Od Fáze 1 |
| **MacBook** | Editace dat, vývoj, sync | Teď a vždy |
| **Mac mini** | "Ruce a oči" — browser automation, GUI akce, computer-use | Fáze 6+ |

### Hlavní princip
- Server = centrální inteligence a entry point
- Telegram = univerzální interface (telefon = primární UI)
- Dokumenty/soubory = zdroj pravdy
- Sync = udržuje realitu aktuální mezi zařízeními
- Mac mini = execution node (server mu říká co dělat, on vykoná a vrátí výsledek)

---

## 🗺️ Fáze postupně

---

### ✅ FÁZE 0 — Lokální prototyp (HOTOVO)

**Co máme:**
- Funkční Telegram bot (`claude-terminal`) běžící na Macbooku
- Claude Sonnet 4.6 jako mozek
- Tools: bash, read_file, write_file, list_dir, gemini_research
- Přístup ke všem složkám v `/Users/jankluz/Projects`
- Voice transcription (Gemini)
- Chat history, lock file, polling

**Háček:** Bot běží jen když je MacBook zapnutý a připojený.

---

### 🔴 FÁZE 1 — Always-on server (PRIORITA Č. 1)

**Cíl:** Bot běží 24/7, dostupný z telefonu odkudkoliv.

#### 1a) Whitelist chat_id (bezpečnost, udělat PŘED deployem)
- Bot teď odpovídá komukoli kdo zná link na bota
- Přidat `ALLOWED_CHAT_IDS` do `.env` (čárkou oddělený list)
- Bot odmítne zprávy od neznámých chat_id s tichým ignorováním (nebo "not authorized")
- **Implementace:** ~10 minut, úprava v `bot.mjs`

#### 1b) VPS výběr a setup
- **Doporučeno:** Hetzner CX22 (2 vCPU, 4 GB RAM, 40 GB disk, ~4-5 EUR/měsíc)
- **OS:** Ubuntu 22.04 LTS
- **Potřeba nainstalovat:**
  - Node.js 20+ (přes nvm)
  - screen nebo pm2 (pro background procesy)
  - git (pro deploy)
- **Setup kroky:**
  1. Vytvořit server na Hetzner
  2. SSH klíč nastavit
  3. Nainstalovat Node.js
  4. Naklonovat / nahrát `claude-terminal`
  5. Vytvořit `.env` na serveru (jiný Telegram token nebo stejný)
  6. Spustit přes `./start.sh`

#### 1c) Process management na serveru
- **Možnost A:** `screen` (teď to tak děláme, funguje)
- **Možnost B:** `pm2` (lepší pro produkci — auto-restart po pádu, logování, monitoring)
  ```bash
  npm install -g pm2
  pm2 start scripts/bot.mjs --name claude-terminal
  pm2 save
  pm2 startup  # auto-start po rebootu serveru
  ```
- **Doporučení:** pm2 pro server, screen pro lokální dev

#### 1d) Sync dat na server (klíčový problém)
Bot na serveru nemá přístup k `/Users/jankluz/Projects` — ty soubory jsou na Macbooku.

**Možnosti:**

| Přístup | Výhody | Nevýhody |
|---------|--------|----------|
| **Syncthing** | Realtime, P2P, žádný cloud, funguje offline | Potřeba nainstalovat na obou zařízeních |
| **rsync + cron** | Jednoduché, spolehlivé | Jednosměrné, ne realtime |
| **GitHub** | Verzování, audit | Git není pro živý stav, venv/node_modules problém |
| **Tailscale + SSHFS** | Přímý přístup k Macbooku ze serveru | MacBook musí být online |

**Doporučení:** Syncthing pro realtime sync projektových složek (know-how-vault, Personal-Brand-Kluz atd.), git pro kód bota.

**Co syncovat na server:**
- `know-how-vault/` — business knowledge
- `Personal-Brand-Kluz/drafts/`, `local_data/` — brand agent data
- Případně další project folders podle potřeby
- **NE:** `node_modules/`, `dist/`, `.git/`, venv složky

**Cesta na serveru:** `/home/jan/Projects/` (stejná struktura jako lokálně)

---

### 🟡 FÁZE 2 — Stabilizace a monitoring

**Cíl:** Bot je robustní, neztrácíme zprávy, víme když padne.

#### 2a) Logování
- pm2 loguje automaticky do `~/.pm2/logs/`
- Přidat health check endpoint (jednoduchý HTTP server na portu 3000)
- UptimeRobot (free) ping každých 5 minut → alert na email/Telegram pokud bot nereaguje

#### 2b) Auto-restart po pádu
- pm2 `--max-restarts 10 --restart-delay 5000`
- Watchdog: pokud bot neodpoví na `/ping` do X minut, pm2 ho restartuje

#### 2c) Deployment workflow
```bash
# Na Macbooku — push změn
git push origin main

# Na serveru — pull a restart
ssh jan@hetzner-ip
cd ~/Projects/claude-terminal
git pull
pm2 restart claude-terminal
```
Nebo: GitHub Actions CI/CD (automatický deploy po push na main) — pro pozdější fázi.

---

### 🟢 FÁZE 3 — Týmové použití

**Cíl:** Každý člen týmu má svého AI asistenta nad vlastními daty.

#### 3a) Uživatelský systém
- Každý uživatel má svůj `chat_id` v databázi (SQLite nebo Postgres)
- Každý má vlastní konverzační historii
- Každý má vlastní workspace (složka na serveru)

#### 3b) Datová izolace
- `/home/jan/Projects/users/{user_id}/` — soukromá data
- `/home/jan/Projects/shared/` — sdílená firemní data (dokumentace, CRM exporty)
- Bot ví které soubory může číst podle role uživatele

#### 3c) Role a přístupy
- `admin` — přístup ke všemu
- `member` — vlastní data + shared
- `readonly` — jen čtení shared dat

#### 3d) Multi-bot nebo multi-user jeden bot
- **Možnost A:** Jeden bot, každý user má svůj chat, izolace přes chat_id
- **Možnost B:** Každý user má vlastní Telegram bot instance
- **Doporučení:** Začít s A (jednodušší), přejít na B až bude potřeba

---

### 📲 FÁZE 4 — Mobilní produktivita (probíhá průběžně)

**Cíl:** "Produktivnější z telefonu než z kanclu."

- Telegram jako primární UI (telefon)
- Hlasové zprávy → přepis → Claude zpracuje → odpověď
- Quick commands: `/todo`, `/status`, `/brief` atd.
- Zkratky pro časté úkoly (bez psaní dlouhých promptů)

---

### 🔄 FÁZE 5 — Pokročilá synchronizace dat

**Cíl:** Realtime sync mezi všemi zařízeními bez manuálního pushování.

#### Syncthing setup (detaily)
```
MacBook ↔ VPS server ↔ (Mac mini)
         ↔ (Windows / jiná zařízení)
```

**Složky k syncu:**
- `know-how-vault/` — read/write ze všech
- Projektové složky dle potřeby

**Exclude patterns (`.stignore`):**
```
node_modules
dist
.git
__pycache__
*.pyc
.venv
venv
*.log
```

---

### 🤖 FÁZE 6 — Computer-use agent (Mac mini)

**Cíl:** AI může fyzicky jednat na počítači — browsing, GUI akce, aplikace.

**Hardware:** Mac mini M4 (~15-35k Kč jednorázově)

**Jak to funguje:**
1. Server (bot) přijme úkol od uživatele
2. Server pošle instrukci Mac mini (přes API / SSH / WebSocket)
3. Mac mini vykoná akci (browser automation, GUI, screenshot)
4. Mac mini vrátí výsledek serveru
5. Server odpoví uživateli

**Mac mini není server — je to worker/execution node.**

**Schopnosti Mac mini agenta:**
- Otevřít URL a přečíst obsah
- Vyplnit formulář
- Udělat screenshot a analyzovat ho
- Pracovat s lokálními aplikacemi (Numbers, Pages, Finder)
- Spustit lokální skripty

**Implementace:** Claude Computer Use API nebo open-source alternativy (OpenOperator, Playwright)

---

### 🏢 FÁZE 7 — Multi-agent / Firma

**Cíl:** Každý zaměstnanec má vlastního agenta, agenti mohou komunikovat.

**Architektura:**
```
[Uživatel A → Telegram] → [Agent A] ─┐
[Uživatel B → Telegram] → [Agent B] ─┼─ [Orchestrátor / Server]
[Uživatel C → Telegram] → [Agent C] ─┘
```

**Agent-to-agent komunikace:**
- "Zjisti od agenta Jany stav projektu."
- Server autentizuje, kontaktuje agenta, vrátí odpověď

**SaaS potenciál:**
- Multi-tenant architektura
- Dashboard pro správu
- API pro integrace
- Billing per agent/user

---

## 📊 Infrastruktura — přehled

### Teď (Fáze 0-1)
| Komponenta | Řešení | Cena |
|-----------|--------|------|
| VPS server | Hetzner CX22 | ~5 EUR/měsíc |
| Telegram bot | python-telegram-bot / Node polling | free |
| LLM | Anthropic API (Claude Sonnet) | pay-per-use |
| Web search | Gemini API | free tier |
| Sync | Syncthing | free |
| Process management | pm2 | free |

### Budoucnost (Fáze 3+)
| Komponenta | Řešení | Cena |
|-----------|--------|------|
| Databáze | Postgres (na stejném VPS) | free |
| Upscale serveru | Hetzner CX32 (4vCPU, 8GB) | ~10 EUR/měsíc |
| Computer-use node | Mac mini M4 | ~15-35k Kč |
| Monitoring | UptimeRobot (free) + pm2 | free |

---

## ⚠️ Potenciální bottlenecky

- **RAM serveru** — každá konverzace drží historii v paměti → při mnoha uživatelích přejít na DB storage
- **Paralelní requesty** — bot teď blokuje jeden chat dokud nedostane odpověď (správně), ale při škálování potřeba worker pool
- **Sync lag** — Syncthing je realtime ale ne instant; pro kritická data zvážit přímý přístup přes DB
- **Anthropic API limits** — rate limiting při mnoha uživatelích → queue system

---

## 🚀 Nejbližší kroky (akční seznam)

- [x] **1.** Přidat whitelist `ALLOWED_CHAT_IDS` do bota (bezpečnost)
- [x] **2.** Zřídit Hetzner CPX22 server (ai-stack-hel1, 89.167.80.25, Helsinki, €5.99/mo)
- [x] **3.** Nainstalovat Node.js 20 + pm2 + git + ufw na serveru
- [x] **4.** Deploy `claude-terminal` na server (`/opt/claude-terminal`, pm2 auto-start)
- [x] **5.** Nastavit Syncthing pro sync celé `Projects/` složky (13 293 souborů synced, latency ~2-5s)
- [x] **6.** Spustit bot na serveru, otestovat z telefonu
- [x] **7.** Health endpoint na portu 3000, deploy.sh pro one-command deploy — UptimeRobot: ruční setup na uptimerobot.com (URL: http://89.167.80.25:3000/)
- [x] **8.** `deploy.sh` — jeden příkaz pro sync kódu + restart pm2
