# Dukaan Saathi

**An agentic AI stock assistant for Indian kirana shops.**

Kiranas tie up 15–20% of working capital in dead stock while running out of fast movers. Dukaan Saathi learns from records the shop **already has**: distributor bills, khata pages and WhatsApp messages. It is useful in the first week, with no billing system to adopt.

Owners use it from **WhatsApp**, **Telegram** or the **web app (PWA)**, in Hindi, Hinglish, Kannada, Tamil, Telugu or English, by text, photo or voice note.

![Dukaan Saathi landing page](docs/screenshots/landing.jpg)

**Contents**
[Hard rules](#the-two-hard-rules) · [Features](#what-it-does) · [Screenshots](#a-look-at-the-app) · [Workflows](#how-it-works) · [Architecture](#architecture) · [Run locally](#run-locally) · [Deploy](#deploy-to-vercel) · [Testing & CI](#testing-and-cicd) · [Accounts & real shops](#accounts-and-real-shops) · [Before real users](#before-using-with-real-shops)

---

## The two hard rules

The LLM handles **language**. Deterministic code handles **numbers, budgets and approvals**. Two rules are enforced in code ([lib/guardrails.ts](lib/guardrails.ts)), never left to a prompt:

1. **Purchases never exceed the weekly cash budget**, minus a reserve for outstanding khata credit (20% of credit owed, capped at 40% of the budget).
2. **The owner approves every order.** The agent and the morning cron can only create *drafts*.

The agent has no tool to approve or place orders, or to change the budget. Anything that commits a shop's money runs inside a per-shop lock ([lib/shop-lock.ts](lib/shop-lock.ts)), and approval re-checks the budget after saving.

---

## What it does

| Capability | How |
|---|---|
| **Reads photos** | A distributor bill becomes stock-in plus expiry dates. A khata page becomes customer credit. A shelf photo becomes counts. Gemini reads the image, a local-name matcher cross-checks every line, and the owner confirms the unsure ones. That teaches the shop's own item names. |
| **Infers sales without a POS** | Velocity comes from the gaps between purchases, "khatam" / "20 bacha" reports and logged write-offs, de-seasonalized for festivals ([lib/forecast.ts](lib/forecast.ts)). |
| **Flags expiry risk** | First-expiry-first-out: how many units of each batch won't sell in time, what that's worth, and what to do (return to the distributor, discount, bundle, or pass to a neighbour). |
| **Plans reorders under a budget** | Two passes: cover every item until its next delivery, then top up by priority. Items at risk of expiry are held back ([lib/reorder.ts](lib/reorder.ts)). |
| **Festival-aware** | [data/festivals.json](data/festivals.json) applies category uplift (sweets ×3 before Diwali, pooja items before Karthigai Deepam…) in each festival's lead window. |
| **Agent on web, WhatsApp and Telegram** | A Gemini function-calling loop with 15 tools ([lib/agent/tools.ts](lib/agent/tools.ts)). It records stock and credit, answers questions, takes voice notes and can reply in speech. |
| **Neighbour market** | Buy and sell near-expiry or slow stock with nearby shops, get directions, pay by UPI and book a vehicle, all from WhatsApp buttons or the app. |
| **Joint bulk orders** | Neighbours pledge quantities together to reach a distributor's bulk slab. |
| **Morning agent** | Vercel Cron at 07:00 IST drafts a reorder and sends a brief. The owner replies **YES / HAAN** to approve. |
| **Market insights** | [/insights](app/insights/page.tsx) shows anonymized pincode-level demand for the next 7 days (at least 3 opted-in shops). This is the view distributors and FMCG brands would use. |

---

## A look at the app

**Today** is the owner's home screen: money at risk of expiry, neighbour deals, a shelf check (out / low / expiring / slow) and what to act on now.

![Today dashboard for a demo shop](docs/screenshots/dashboard.jpg)

**Orders** shows draft reorders grouped by distributor. The budget meter updates as drafts are created, and nothing is placed until the owner taps **Approve**.

![Orders screen with drafts waiting for approval](docs/screenshots/orders.jpg)

The app is mobile-first: **Today · Stock · Scan · Orders · Ask**, plus **Market** and **Settings**.

---

## How it works

### 1. System overview

```mermaid
flowchart LR
    Owner(["Shop owner"])

    subgraph Channels
        WA["WhatsApp<br/>(Twilio)"]
        TG["Telegram bot"]
        Web["Web app / PWA"]
    end

    subgraph App["Next.js 15 on Vercel"]
        Inbound["lib/inbound.ts<br/>shared message handler"]
        API["app/api/*<br/>route handlers"]
        Agent["Agent loop<br/>lib/agent"]
        Core["Deterministic core<br/>forecast, reorder, guardrails,<br/>orders, ingest"]
        Cron["Cron<br/>daily brief, retention"]
    end

    Gemini[["Gemini<br/>language and vision"]]
    Store[("Store interface<br/>Supabase or in-memory")]

    Owner --> WA & TG & Web
    WA & TG --> Inbound
    Web --> API
    Inbound --> Agent
    API --> Agent
    Inbound --> Core
    API --> Core
    Agent <--> Gemini
    Agent -->|"tools: read and draft only"| Core
    Cron --> Core
    Core <--> Store
```

### 2. The daily loop

From a photo of a bill to an approved order.

```mermaid
sequenceDiagram
    actor Owner
    participant App as Dukaan Saathi
    participant AI as Gemini

    Owner->>App: Photo of bill, khata or shelf
    App->>AI: Read the image
    AI-->>App: Line items
    App->>Owner: Confirm unsure lines
    Note over App: Forecast, expiry risk, reorder plan
    App->>Owner: 07:00 brief with draft orders
    Owner->>App: YES / HAAN
    App-->>Owner: Final order for the salesman
```

### 3. Guardrails: how an order is approved

The only path to a committed order. No LLM is involved.

```mermaid
sequenceDiagram
    actor Owner
    participant App as Dukaan Saathi
    participant Guard as Guardrails

    App->>Owner: Draft waiting for approval
    Owner->>App: Approve
    App->>Guard: Lock the shop, check budget
    alt Within budget
        Guard->>Guard: Save, then check again
        Guard-->>Owner: Approved
    else Over budget
        Guard-->>Owner: Stays a draft, with the reason
    end
```

**Usable budget** = weekly cash budget − khata reserve − orders approved in the last 7 days. On WhatsApp and Telegram, only the owner's linked number can approve.

### 4. Reorder planning

```mermaid
flowchart LR
    A["Forecast<br/>demand"] --> B["Ignore stock that<br/>will expire unsold"]
    B --> C["Pass 1<br/>cover till next delivery"]
    C --> D["Pass 2<br/>top up by priority"]
    D --> E(["Draft per<br/>distributor"])
```

Both passes stop at the usable budget, and whatever doesn't fit is deferred. Perishables are capped at what sells before expiry, and festivals raise the forecast.

### 5. Message routing (WhatsApp and Telegram)

```mermaid
flowchart LR
    M(["Message"]) --> R{"What is it?"}
    R -->|Button or command| C["Run command"]
    R -->|YES / NO| A["Approve or<br/>drop drafts"]
    R -->|Photo| P["Read and save"]
    R -->|Voice note| V["Transcribe"]
    R -->|Anything else| G["AI agent"]
    V --> G

    classDef code fill:#e4ff00,stroke:#111,color:#111
    classDef ai fill:#111,stroke:#111,color:#fff
    class C,A code
    class P,V,G ai
```

**Yellow** is deterministic code; **black** uses AI. [lib/inbound.ts](lib/inbound.ts) checks commands and approvals first. Changing anything needs the linked owner, and a voice note can never approve an order.

### 6. The agent loop

```mermaid
sequenceDiagram
    actor Owner
    participant Agent
    participant AI as Gemini
    participant Tools

    Owner->>Agent: Question or update
    loop Up to 6 steps
        Agent->>AI: Conversation and 15 tools
        AI-->>Agent: Tool call
        Agent->>Tools: Validate and run
        Tools-->>Agent: Result
    end
    AI-->>Agent: Final answer
    Agent-->>Owner: Reply in their language
```

No new step starts after 40s, the hard stop is at 52s, and overloaded models fall back to another Gemini model. Prices come from the catalog and past bills, never the model. Every run is logged to `agent_runs`.

### 7. Neighbour market and vehicle booking

Neighbours are grouped by PIN code. Every step is a button or a typed command running as deterministic code.

```mermaid
sequenceDiagram
    actor Seller as Seller shop
    participant App as Dukaan Saathi
    actor Buyer as Buyer shop
    actor Porter

    Seller->>App: SELL near-expiry item (qty, price)
    App->>Buyer: Deal alert with BUY / ACCEPT buttons
    Buyer->>App: BUY 7631 (quantity)
    App->>Seller: Request, stock held for 24h
    Seller->>App: ACCEPT 7631
    App->>Buyer: Accepted, UPI pay panel and directions
    Buyer->>App: BOOK 7631 AUTO 268
    App->>Porter: Job offer (vehicle, price)
    Porter-->>Buyer: Pickup OTP and tracking
    Porter->>Seller: Pickup, then delivery
    App->>App: Stock moves between shops
```

### 8. Joint bulk orders

```mermaid
flowchart LR
    A["Start from<br/>draft orders"] --> B["Neighbours<br/>get an alert"]
    B --> C["Each adds<br/>a quantity"]
    C --> D(["Starter orders<br/>at the bulk rate"])
```

A proposal stays open for 48 hours. Nothing is ordered or paid for by this step itself.

---

## Architecture

```
Next.js 15 (App Router) + React 19 + Tailwind 4, deployed on Vercel
├─ app/(shop)/…          Today · Stock · Scan · Orders · Market · Ask · Settings
├─ app/insights          distributor / brand view (aggregated, anonymized)
├─ app/api/agent         web chat → agent
├─ app/api/whatsapp      Twilio webhook (replies asynchronously via after())
├─ app/api/telegram      Telegram webhook (same handler as WhatsApp)
├─ app/api/cron/*        daily-brief and retention jobs (vercel.json)
├─ lib/inbound.ts        shared WhatsApp/Telegram message handler
├─ lib/wa-commands.ts    deterministic button and typed commands
├─ lib/agent/            Gemini tool loop, model fallback, deadlines, audit trail
├─ lib/ai/               Gemini wrapper, document/photo reading, speech
├─ lib/…                 forecast, reorder, guardrails, orders, ingest, snapshot,
│                        marketplace, joint, transport, cluster, insights (unit-tested)
└─ lib/db/               Store interface: Supabase (PostgREST) or in-memory
```

| Layer | Choice |
|---|---|
| UI | Next.js 15, React 19, Tailwind 4, installable PWA |
| AI | Gemini via `@google/genai`, optionally on Vertex AI (`asia-south1`) for data residency |
| Data | Supabase Postgres, or an in-memory store with seeded demo shops when no keys are set |
| Channels | Twilio WhatsApp (buttons, list-pickers, templates), Telegram bot |
| Scheduling | Vercel Cron: daily brief at 01:30 UTC (07:00 IST) and a retention job |
| Auth | scrypt-hashed passwords, HMAC-signed session cookies |

**Persistence.** `lib/db/store.ts` defines the `Store` interface, the only persistence boundary. It has two implementations, `memory.ts` and `supabase.ts`. A new persisted feature touches the `Store` method, both implementations and a new numbered file in `supabase/migrations/`.

---

## Run locally

```bash
npm install
cp .env.example .env.local   # every key is optional
npm run dev                  # http://localhost:3000
npm test                     # vitest unit and integration tests
npm run lint
npx tsc --noEmit
```

With no keys set, the app runs on an in-memory store seeded with three demo Koramangala kiranas and six weeks of synthetic history, plus the "Try a sample bill" flow. Pick a demo shop on the landing page to explore.

> If you do have real keys in `.env.local`, blank them before a local smoke test so you never touch live Supabase, Twilio or Telegram.

---

## Deploy to Vercel

1. **Supabase.** Create a project, open the SQL Editor and run the migrations in `supabase/migrations/` in order:

   | File | Adds |
   |---|---|
   | [0001_init.sql](supabase/migrations/0001_init.sql) | core tables |
   | [0002_accounts.sql](supabase/migrations/0002_accounts.sql) | accounts and sessions |
   | [0003_marketplace.sql](supabase/migrations/0003_marketplace.sql) | neighbour market |
   | [0004_transport.sql](supabase/migrations/0004_transport.sql) | vehicle booking |
   | [0005_telegram.sql](supabase/migrations/0005_telegram.sql) | Telegram linking |
   | [0006_insights_consent.sql](supabase/migrations/0006_insights_consent.sql) | insights opt-in |
   | [0007_wa_window.sql](supabase/migrations/0007_wa_window.sql) | WhatsApp 24-hour window |
   | [0008_joint_orders.sql](supabase/migrations/0008_joint_orders.sql) | joint orders |
   | [0009_upi_payments.sql](supabase/migrations/0009_upi_payments.sql) | UPI payments and porter accounts |
   | [0010_privacy.sql](supabase/migrations/0010_privacy.sql) | DPDP Act consent records |
   | [0011_voice.sql](supabase/migrations/0011_voice.sql) | voice replies, five languages |

   Copy the project URL and the service-role (secret) key.
2. **Gemini.** Create an API key at <https://aistudio.google.com/apikey>.
3. **Vercel.** Import the GitHub repo (framework: Next.js, no build settings needed) and add the environment variables:

   | Variable | Notes |
   |---|---|
   | `GEMINI_API_KEY` | optionally `GEMINI_MODEL` and `GEMINI_FALLBACK_MODELS` |
   | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | server-only; never prefix with `NEXT_PUBLIC_` |
   | `SESSION_SECRET` | long random string; signs login cookies |
   | `CRON_SECRET` | long random string; Vercel Cron sends it automatically. Protects the morning brief and the retention job |
   | `PRIVACY_CONTACT_EMAIL`, `PRIVACY_CONTACT_NAME` | shown on `/privacy` as the grievance contact. Required before real users sign up (see [docs/DPDP.md](docs/DPDP.md)) |
   | `GOOGLE_CLOUD_PROJECT` (+ `GOOGLE_CLOUD_LOCATION`, `GOOGLE_APPLICATION_CREDENTIALS_JSON`) | optional: run Gemini on Vertex AI to keep data in India. On `GEMINI_API_KEY`, use a paid-tier key |

4. **Deploy.** The first visit seeds the demo shops. Deploys run from GitHub Actions (see [docs/CI-CD.md](docs/CI-CD.md)).
5. **WhatsApp (optional).** In the Twilio Console open Messaging → Try it out → WhatsApp sandbox and set "When a message comes in" to `https://<app>.vercel.app/api/whatsapp` (POST). Add `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_WHATSAPP_FROM` in Vercel, save the owner's number in Settings and join the sandbox from that phone.
6. **Telegram (optional, easiest for alerts).** Message [@BotFather](https://t.me/BotFather), send `/newbot` and put the token in `TELEGRAM_BOT_TOKEN`. After deploying, register the webhook once:

   ```bash
   curl -X POST -H "Authorization: Bearer <CRON_SECRET>" https://<app>.vercel.app/api/telegram/setup
   ```

   In the app, Settings → Telegram → Open Telegram → Start links the owner's chat. The brief and market alerts go to Telegram when it's linked, otherwise WhatsApp. Locally, use a tunnel (`ngrok http 3000`).

**Notes**
- Vercel Hobby allows one cron run per day per job, enough for the morning brief.
- API routes set `maxDuration = 60`. The agent stops starting new steps after 40s and gives up on model calls at 52s.
- Photos are downscaled in the browser before upload, to stay under Vercel's 4.5 MB request limit.

---

## Testing and CI/CD

- **Unit and integration tests:** `npm test` (Vitest, `tests/`). They use the in-memory store seeded with a fixed `NOW`, so results are reproducible.
- **End-to-end:** Playwright specs in [e2e/](e2e), run against the preview deployment.

```mermaid
flowchart LR
    PR["Pull request"] --> C["Lint, types,<br/>tests, build"]
    PR --> M["Migrations apply<br/>to empty Postgres"]
    PR --> Sec["Dependency review,<br/>secret scan, CodeQL"]
    C --> Prev["Preview deploy"]
    Prev --> E2E["Playwright e2e"]
    Prev --> LH["Lighthouse"]
    E2E & LH & M & Sec --> AM["Auto-merge"]
    AM --> Main["Push to main"]
    Main --> Prod["Production deploy"]
    Prod --> Smoke{"Smoke test<br/>passes?"}
    Smoke -- "Yes" --> Live["Live"]
    Smoke -- "No" --> RB["Automatic rollback"]
```

Full details and the required secrets are in [docs/CI-CD.md](docs/CI-CD.md).

---

## Accounts and real shops

- **Sign up** at `/signup`: username and password, then shop name, PIN code, weekly budget, language and suppliers. Passwords are scrypt-hashed with a per-user salt; sessions are HMAC-signed cookies ([lib/auth.ts](lib/auth.ts)).
- **Day 1.** A new shop sees a getting-started checklist. The first scanned bill adds stock and expiry dates, and forecasts sharpen with every bill and update.
- **Demo shops** (`is_demo`) are open to anyone from the landing page. "Reset demo data" only ever replaces demo shops.
- **Neighbours** are grouped by PIN code.
- **WhatsApp linking.** Settings → Link WhatsApp issues a 6-digit code, and the owner sends `LINK 123456` from their phone. Only a linked number can approve orders by replying YES/HAAN.
- **WhatsApp buttons** are Twilio Content API messages, which WhatsApp allows without template approval within 24 hours of the owner's last message. Outside that window only an approved template is delivered: create one in Twilio's Content Template Builder with a single variable `{{1}}` and set `TWILIO_NOTIFY_TEMPLATE_SID`. Without it, those messages are not sent on WhatsApp (link Telegram instead). If buttons are accepted by Twilio but never reach the phone, set `WHATSAPP_BUTTONS=false` to send plain text.

<details>
<summary><b>Typed commands</b> (every button sends one of these)</summary>

`MENU`, `DEALS`, `MYDEALS`, `SELLMENU`, `BUY <code> <qty>`, `ACCEPT` / `DECLINE` / `CANCEL <code>`, `SELL <code> <qty> <price>`, `UNLIST <code>`, `ROUTE <code>`, `VAN <code>`, `BOOK <code> <BIKE|AUTO|ACE|PICKUP|TRUCK> <price> [HELP]`, `TRACK <code>`, `CANCEL VAN <code>`.

The 4-character codes come from `shortCode` in [lib/wa-reply.ts](lib/wa-reply.ts) and also show on the app's Market cards.

</details>

---

## Before using with real shops

- Add password reset and, ideally, phone OTP login. Login attempts are rate-limited per server instance only.
- Set `WHATSAPP_DEMO_FALLBACK=false` so unknown numbers can't talk to a demo shop.
- Verify the lunar festival dates (marked `approx`) each year.
- Grow the catalog ([data/catalog.ts](data/catalog.ts), about 60 SKUs today) from real distributor price lists. Shops also add items and aliases as they scan.
- Complete the privacy checklist in [docs/DPDP.md](docs/DPDP.md).
