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

What a shop sees every day, from the first bill to an approved order.

```mermaid
flowchart TD
    A["Owner snaps a bill,<br/>khata page or shelf"] --> B["Gemini reads the photo"]
    B --> C["Matcher links lines<br/>to catalog and shop aliases"]
    C --> D{"Confident<br/>match?"}
    D -- "No" --> E["Owner confirms the line<br/>(shop learns the alias)"]
    D -- "Yes" --> F
    E --> F["Stock, expiry dates<br/>and credit saved"]
    F --> G["Forecast velocity<br/>and expiry risk"]
    G --> H["07:00 IST cron or<br/>owner taps Draft"]
    H --> I["Reorder plan<br/>within budget"]
    I --> J["Draft orders<br/>per distributor"]
    J --> K["Brief sent on<br/>Telegram or WhatsApp"]
    K --> L{"Owner approves?"}
    L -- "YES / HAAN / Approve" --> M["Budget re-checked<br/>and order approved"]
    L -- "NO" --> N["Drafts dropped"]
    M --> O["Owner gives the order<br/>to the salesman"]
```

### 3. Guardrails: how an order is approved

The only path to a committed order. There is no LLM step and no agent tool in it.

```mermaid
flowchart TD
    S["Draft created by<br/>agent, cron or owner"] --> P["Status: pending_approval"]
    P --> Q{"Who is asking<br/>to approve?"}
    Q -- "Agent or cron" --> X["Refused:<br/>no such tool or permission"]
    Q -- "Unlinked sender" --> X2["Asked to link their number<br/>in Settings"]
    Q -- "Verified owner" --> L["Take the per-shop lock"]
    L --> B1{"Total within<br/>usable budget?"}
    B1 -- "No" --> E["Rejected:<br/>over budget"]
    B1 -- "Yes" --> W["Save status: approved<br/>(only if still pending)"]
    W --> B2{"Budget still OK after<br/>saving? Catches a<br/>concurrent approval"}
    B2 -- "No" --> U["Undo to pending,<br/>tell the owner"]
    B2 -- "Yes" --> D["Approved"]

    subgraph Budget["usable budget"]
        direction LR
        R1["weekly cash budget"] --- R2["minus khata reserve<br/>20% of credit, max 40% of budget"] --- R3["minus orders approved<br/>in the last 7 days"]
    end
    B1 -.-> Budget
```

### 4. Reorder planning

```mermaid
flowchart TD
    I["Stock snapshot<br/>from buildSnapshot"] --> F["Forecast sales velocity<br/>no POS needed"]
    F --> Z["De-seasonalize with<br/>festival calendar"]
    Z --> H["Hold back items with<br/>stock at risk of expiry"]
    H --> P1["Pass 1: cover every item<br/>until its next delivery"]
    P1 --> P2["Pass 2: top up by priority<br/>urgency, festival uplift,<br/>margin, past stock-outs"]
    P2 --> C["Cap perishables at what<br/>sells before expiry"]
    C --> BU{"Within usable budget?"}
    BU -- "Over" --> T["Trim lowest priority lines"]
    T --> BU
    BU -- "Within" --> G["Group by distributor<br/>into draft orders"]
```

### 5. Message routing (WhatsApp and Telegram)

[lib/inbound.ts](lib/inbound.ts) is the one handler both channels share. The order matters: money-moving paths are checked first and are deterministic.

```mermaid
flowchart TD
    M["Incoming message"] --> SET{"AGREE or<br/>VOICE ON/OFF?"}
    SET -- "Yes" --> SR["Update setting<br/>(owner only)"]
    SET -- "No" --> CMD{"Typed or button command?<br/>ACCEPT 7631, BOOK 7631 AUTO 268,<br/>MENU..."}
    CMD -- "Yes" --> RC["runCommand<br/>deterministic, linked owner only"]
    CMD -- "No" --> YN{"Exactly YES or NO<br/>typed, not voice?"}
    YN -- "Yes, with pending drafts" --> OWN{"Verified owner?"}
    OWN -- "Yes" --> DEC["decideOrder for each draft"]
    OWN -- "No" --> LINK["Ask to link number"]
    YN -- "No" --> RL{"Rate limit<br/>ok?"}
    RL -- "No" --> SLOW["Ask to wait a minute"]
    RL -- "Yes" --> MEDIA{"Attachment?"}
    MEDIA -- "Photo" --> ING["Ingest bill, khata<br/>or shelf (owner only)"]
    MEDIA -- "Voice note" --> TR["Transcribe, then the agent<br/>answers the words.<br/>Never treated as YES/NO"]
    MEDIA -- "None" --> AG["Agent<br/>read-only if sender unlinked"]
    TR --> AG
    AG --> OUT["Reply with text<br/>and tap-able buttons"]
```

### 6. The agent loop

```mermaid
flowchart TD
    U["Owner message"] --> S["System prompt<br/>(language, behaviour rules)"]
    S --> G["Gemini with<br/>function declarations"]
    G --> Q{"Tool call?"}
    Q -- "Yes" --> T["runTool: read inventory,<br/>forecast, plan, create draft,<br/>record stock or credit,<br/>market, directions, quote"]
    T --> V["Server validates input<br/>and prices from catalog,<br/>never from the model"]
    V --> G
    Q -- "No" --> R["Final reply<br/>in owner's language"]
    G -.->|"limits"| L["max 6 steps, no new step<br/>after 40s, hard stop at 52s,<br/>fallback across Gemini models"]
    R --> AU[("agent_runs<br/>audit log")]
```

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
    A["Shop starts a joint proposal<br/>for items near a bulk slab"] --> B["Nearby shops get an alert<br/>with a suggested quantity"]
    B --> C["Each shop pledges<br/>its own quantity"]
    C --> D{"Slab reached<br/>within 48 hours?"}
    D -- "Yes" --> E["Proposer closes it and<br/>orders in bulk<br/>(still owner-approved)"]
    D -- "No" --> F["Proposal expires"]
```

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
