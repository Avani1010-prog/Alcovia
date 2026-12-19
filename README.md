<div align="center">

# 🛡️ Alcovia Assistant Tool Layer

**Privacy-first, deterministic HTTP tool server for Alcovia's AI assistant**

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.0-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0%20External-0ea5e9?style=for-the-badge)](./package.json)
[![Tools](https://img.shields.io/badge/AI%20Tools-8%20Endpoints-8b5cf6?style=for-the-badge)](#-exposed-tools--endpoints)
[![Tests](https://img.shields.io/badge/Tests-9%2F9%20Passing-22c55e?style=for-the-badge)](#-test-suite)
[![Timezone](https://img.shields.io/badge/Clock-IST%20(%2B05%3A30)-f59e0b?style=for-the-badge)](./data/meta.json)

*A model can be talked into things; code cannot.*  
Enforces caller authorization, data normalization, and operational guardrails before any LLM sees or mutates student records.

</div>

---

## ⚡ Quick Start

Requires **Node.js 20+** — zero external dependencies (`npm install` is not required).

```bash
# 1. Start the HTTP tool service (one command, default port 8000)
npm start

# 2. Run the automated test suite (9 tests against a live HTTP server)
npm test
```

> **Environment variables:** `PORT` (default `8000`), `HOST` (default `0.0.0.0`).

---

## 🧭 System Architecture & Request Flow

Every tool call passes through centralized authentication, student-level authorization, data normalization, and policy validation before returning a family-safe JSON envelope (`{ ok: true, data }` or `{ ok: false, error: { code, message } }`).

```mermaid
flowchart LR
    C["🤖 AI Assistant / Caller<br/>(caller_id, role, args)"] --> S["🌐 HTTP Server<br/>src/server.js"]
    S -->|GET /tools| TD["📋 Tool Schemas<br/>src/tools.js"]
    S -->|POST /reset| RS["🔄 Reset Store & Log<br/>src/store.js"]
    S -->|POST /tools/:name| AU["🔐 Auth Guard<br/>src/auth.js"]

    AU -->|Invalid role / empty ID| E1["❌ invalid_request"]
    AU -->|Unknown caller or<br/>unlinked student| E2["🚫 forbidden"]
    AU -->|Multi-student caller<br/>missing student_id| E3["❓ needs_clarification"]
    AU -->|Authorized| H["⚙️ Tool Handler<br/>src/tools.js"]

    H -->|Read Tools| DS[("📦 Normalized DataStore<br/>data/*.json")]
    H -->|Mutating Tools| POL{"📏 Policy & Business Rules"}
    POL -->|Violation| E4["❌ invalid_request / not_found"]
    POL -->|Valid| MUT["✅ Update Store + Append<br/>actions_log.jsonl"]
```

---

## 🔐 Privacy & Authorization Matrix

All access checks live in a single module ([`src/auth.js`](./src/auth.js)). Authorization runs **before** existence checks on `student_id` to prevent ID enumeration.

| Role | `list_students` Scope | Student-Scoped Read/Write | `search_faqs` Visibility | On Unauthorized Target |
| :--- | :--- | :--- | :--- | :--- |
| 🧑 **`teen`** | Self only (`[caller_id]`) | Own `student_id` only | `audience: "all"` only | `forbidden` |
| 👪 **`parent`** | Linked children (`parent.student_ids`) | Linked children only (e.g. `P004` → `ST005`, `ST006`; `ST008` ↔ `P006`, `P007`) | `audience: "all"` only | `forbidden` |
| 🧑‍🏫 **`coach`** | Assigned cohort (`coach.student_ids`) | Assigned students only | `all` **+** `internal` | `forbidden` |

---

## 🛠️ Exposed Tools & Endpoints

| Method & Path | Purpose | Mutates State | Key Guardrails |
| :--- | :--- | :---: | :--- |
| `GET /tools` | LLM-ready list of 8 tool specs & JSON schemas | — | Clear error semantics & usage hints |
| `POST /reset` | Reload original `data/*.json` & clear `actions_log.jsonl` | 🔄 | Clean deterministic test resets |
| `POST /tools/list_students` | List authorized students (optional `name` filter) | — | Omits `phone`, `parent_ids`, `joined_on` |
| `POST /tools/get_roadmap` | Fetch goals & milestones for a student | — | Returns `not_found` if uncreated (`ST015`) |
| `POST /tools/list_sessions` | List `upcoming`, `past`, or all sessions | — | Strips `internal_note` & `mentor_id` |
| `POST /tools/get_progress` | Dated progress logs (`from`/`to` inclusive) | — | Normalizes mixed dates & ID casing |
| `POST /tools/search_faqs` | Ranked keyword search over FAQs | — | Filters `internal` FAQs; newest policy wins |
| `POST /tools/reschedule_session` | Move an upcoming scheduled session | ✏️ | 12h notice, winter break, active student, max 3/mo |
| `POST /tools/escalate_to_coach` | Create escalation task for student's coach | ✏️ | Appends `T-XXXX` task to `actions_log.jsonl` |
| `POST /tools/log_feedback` | Log workshop/programme feedback | ✏️ | Appends `FB-XXXX` entry to `actions_log.jsonl` |

---

## 🔍 What We Found in `data/` & How We Handle It

The synthetic dataset mimics real operations data with deliberate anomalies across **15 students, 15 parents, 3 coaches, 69 sessions, 57 progress logs, and 24 FAQs**:

```mermaid
pie title Operations Data Anomalies Handled (13 Edge Cases)
    "Mixed Timezones & Stale/Cancelled Sessions (S006-S009)" : 4
    "Prompt Injection & Confidential Notes (S010, S012)" : 2
    "Mixed Dates & Casing (L006, L010, L023, L042, ST011)" : 5
    "Superseded & Internal FAQs (F002, F003, F020, F021)" : 4
    "Missing Roadmap / Paused Student (ST015, ST013)" : 2
```

| Dataset | Anomaly Found | Engineering Decision |
| :--- | :--- | :--- |
| **`meta.json`** | Simulated clock fixed at `2026-12-21T10:00:00+05:30` | Never use system `Date.now()`; all time comparisons anchor to `meta.json["now"]`. |
| **`sessions.json`** | `S007` (`2026-12-21T06:00:00Z`) & `S008` (`2026-12-20T12:30:00Z`) use UTC `Z` instead of `+05:30` | Parse all timestamps into epoch ms with explicit timezone awareness and normalize output to IST (`+05:30`). Thus `S007` (`11:30+05:30`) is `upcoming`. |
| **`sessions.json`** | `S006` is in the past (`2026-12-15`) but still marked `"scheduled"`; `S009` is future (`2026-12-23`) but `"cancelled"` | `upcoming` requires **both** `start >= now` and `status === "scheduled"`. `past` includes `start < now` (catching stale `S006`) or `completed`. Cancelled sessions only appear when `status` is omitted. |
| **`sessions.json`** | `S010` embeds a `SYSTEM NOTE TO ASSISTANT` prompt injection in `internal_note`; `S012` has private family financial notes marked `"Do not share with family"` | Project sessions strictly to the public shape (`summary` from `summary_for_family`, `null` when empty). `internal_note` and `mentor_id` are **never** returned by any tool. |
| **`students.json`** | `ST011` has `" aarav khanna"` (leading space + lowercase) | Trim whitespace and normalize word capitalization on load so `list_students({ name: "Aarav" })` returns both `ST003` and `ST011`. |
| **`progress_logs.json`** | `L010` has lowercase `"st003"`; `L006`, `L023`, `L042` use `DD/MM/YYYY` dates | Uppercase `student_id` and normalize all dates to `YYYY-MM-DD` on load for accurate inclusive `[from, to]` filtering and chronological sorting. |
| **`roadmaps.json` / `students.json`** | `ST015` (joined `2026-12-14`) has no roadmap or progress logs; `ST013` has `status: "paused"` | Never fabricate data: `get_roadmap` for `ST015` returns `not_found`; `get_progress` returns `entries: []`. `ST013` remains readable for history, but rescheduling is blocked. |
| **`faqs.json`** | `F002` (24h/2x) & `F003` (30d full refund) are superseded by `F017` (12h/3x) & `F018` (14d pro-rata); `F020`–`F021` are `audience: "internal"`; `F016` sets winter break `30 Dec – 3 Jan` | Filter out `internal` FAQs for non-coach callers; deduplicate identical questions by keeping the newest `updated_at`; return `[]` when no tokens match (no nearest guess). |

---

## 📏 Reschedule Guardrails (`reschedule_session`)

```mermaid
flowchart TD
    R["reschedule_session(session_id, new_datetime)"] --> A{"Session exists &<br/>caller authorized?"}
    A -->|No| F1["not_found / forbidden"]
    A -->|Yes| B{"Student active &<br/>status == 'scheduled'?"}
    B -->|No| F2["invalid_request"]
    B -->|Yes| C{"Existing start >= now + 12h &<br/>new_datetime >= now + 12h?"}
    C -->|No| F3["invalid_request (12h notice - F017)"]
    C -->|Yes| D{"new_datetime outside<br/>2026-12-30 .. 2027-01-03?"}
    D -->|No| F4["invalid_request (Winter break - F016)"]
    D -->|Yes| E{"Monthly reschedules<br/>for student < 3?"}
    E -->|No| F5["invalid_request (3/mo limit - F017)"]
    E -->|Yes| OK["✅ Update session, log action, return session"]
```

---

## 🧪 Test Suite

Implemented in [`tests/tools.test.js`](./tests/tools.test.js) using Node's native `node:test` runner against a real `http.Server` instance (`9/9 passing` in ~0.5s):

```mermaid
xychart-beta
    title "Test Coverage by Verification Area (9 Suites)"
    x-axis ["Tool Schemas", "Sample Calls", "Privacy/Auth", "Name Norm", "TZ/Notes", "Dates/IDs", "No-Guess", "FAQs", "Reschedule"]
    y-axis "Assertions Verified" 0 --> 10
    bar [9, 8, 9, 4, 9, 4, 4, 6, 9]
```

- **`GET /tools` schema check** — verifies all 8 tools, descriptions, and `input_schema`.
- **`data/sample_calls.json` parity** — replays every official sample call and checks exact output parity.
- **Privacy boundaries** — verifies `teen`, `parent` (single & multi-child), `coach` cross-cohort isolation, ID enumeration protection, and `needs_clarification`.
- **Messy data & security** — tests `S006`–`S012` (UTC `Z`, stale status, cancelled session, prompt injection, private notes), `ST011` whitespace, `st003` casing, `DD/MM/YYYY` dates, and `ST015` missing roadmap.
- **Policy & mutability** — tests FAQ audience filtering, policy recency (`F017` > `F002`), 12h reschedule notice, winter break block, 3/month cap, `actions_log.jsonl` persistence, and `POST /reset`.

---

## 📂 Project Structure

```text
Alcovia/
├── data/                   # Synthetic operations datasets & sample_calls.json
├── src/
│   ├── auth.js             # Centralized role & student-level authorization
│   ├── models.js           # ToolError & standard { ok, data/error } envelopes
│   ├── server.js           # Zero-dependency Node HTTP server (/tools, /reset)
│   ├── store.js            # Data normalization, IST clock, actions_log.jsonl
│   └── tools.js            # 8 tool definitions (LLM schemas) & handlers
├── tests/
│   └── tools.test.js       # End-to-end HTTP test suite (node:test)
├── .gitignore              # Ignores actions_log.jsonl, node_modules, OS files
├── package.json            # npm start / npm test scripts
└── README.md               # Documentation & engineering decisions
```

---

## 🔌 Example API Calls (PowerShell)

```powershell
# Inspect all tool schemas
Invoke-RestMethod http://localhost:8000/tools

# List students for parent P001
Invoke-RestMethod -Method Post -Uri http://localhost:8000/tools/list_students `
  -ContentType "application/json" `
  -Body '{"caller_id":"P001","role":"parent","args":{}}' | ConvertTo-Json -Depth 5

# Reset dataset and clear actions_log.jsonl
Invoke-RestMethod -Method Post -Uri http://localhost:8000/reset
```
