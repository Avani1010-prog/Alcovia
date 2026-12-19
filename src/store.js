/**
 * In-memory data store backed by the synthetic JSON files in data/.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const TZ_SUFFIX_RE = /(Z|[+-]\d{2}:\d{2})$/i;

/**
 * Parse an ISO-8601 timestamp with explicit timezone offset into epoch ms.
 * @param {string} value
 * @returns {number}
 */
export function parseIsoDatetimeMs(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("Datetime must be a non-empty ISO-8601 string.");
  }
  const text = value.trim();
  if (!TZ_SUFFIX_RE.test(text)) {
    throw new Error(`Datetime must include a timezone offset: ${value}`);
  }
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid ISO-8601 datetime: ${value}`);
  }
  return ms;
}

/**
 * Format epoch ms as an IST (+05:30) ISO-8601 string (e.g. 2026-12-21T10:00:00+05:30).
 * @param {number} ms
 * @returns {string}
 */
export function formatIstDatetime(ms) {
  const ist = new Date(ms + IST_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}` +
    `T${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}:${pad(ist.getUTCSeconds())}+05:30`
  );
}

/**
 * Return the YYYY-MM-DD calendar date in IST for an epoch ms timestamp.
 * @param {number} ms
 * @returns {string}
 */
export function istDateString(ms) {
  return formatIstDatetime(ms).slice(0, 10);
}

/**
 * Return the (year, month) tuple in IST for an epoch ms timestamp.
 * @param {number} ms
 * @returns {string}
 */
export function istYearMonth(ms) {
  return formatIstDatetime(ms).slice(0, 7);
}

/**
 * Parse YYYY-MM-DD or DD/MM/YYYY date strings found in operations data into YYYY-MM-DD.
 * @param {string} value
 * @returns {string}
 */
export function parseFlexibleDate(value) {
  const text = String(value).trim();
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}`;
  }
  match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
  if (match) {
    return `${match[3]}-${match[2]}-${match[1]}`;
  }
  throw new Error(`Unrecognized date format: ${value}`);
}

export class DataStore {
  constructor(dataDir = path.join(ROOT_DIR, "data"), logPath = path.join(ROOT_DIR, "actions_log.jsonl")) {
    this.dataDir = dataDir;
    this.logPath = logPath;
    this.reset();
  }

  _loadJson(filename) {
    const raw = fs.readFileSync(path.join(this.dataDir, filename), "utf-8");
    return JSON.parse(raw);
  }

  reset() {
    const meta = this._loadJson("meta.json");
    this.nowMs = parseIsoDatetimeMs(meta.now);

    this.students = new Map();
    for (const s of this._loadJson("students.json")) {
      const sid = s.student_id.trim().toUpperCase();
      const cleanedName = s.name
        .trim()
        .split(/\s+/)
        .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
        .join(" ");
      this.students.set(sid, { ...s, student_id: sid, name: cleanedName });
    }

    this.parents = new Map();
    for (const p of this._loadJson("parents.json")) {
      const pid = p.parent_id.trim().toUpperCase();
      this.parents.set(pid, p);
    }

    this.coaches = new Map();
    for (const c of this._loadJson("coaches.json")) {
      const cid = c.coach_id.trim().toUpperCase();
      this.coaches.set(cid, c);
    }

    this.roadmaps = new Map();
    for (const r of this._loadJson("roadmaps.json")) {
      const sid = r.student_id.trim().toUpperCase();
      this.roadmaps.set(sid, r);
    }

    this.sessions = new Map();
    for (const sess of this._loadJson("sessions.json")) {
      const sessId = sess.session_id.trim().toUpperCase();
      const sid = sess.student_id.trim().toUpperCase();
      const startMs = parseIsoDatetimeMs(sess.start);
      this.sessions.set(sessId, {
        ...sess,
        session_id: sessId,
        student_id: sid,
        start: formatIstDatetime(startMs),
        _startMs: startMs,
      });
    }

    this.progressLogs = this._loadJson("progress_logs.json").map((entry) => ({
      log_id: entry.log_id,
      student_id: entry.student_id.trim().toUpperCase(),
      date: parseFlexibleDate(entry.date),
      text: entry.text,
      logged_by: entry.logged_by ?? null,
    }));

    this.faqs = this._loadJson("faqs.json").map((faq) => ({
      ...faq,
      _updatedDate: parseFlexibleDate(faq.updated_at),
    }));

    this.rescheduleCounts = new Map();
    this._taskSeq = 0;
    this._feedbackSeq = 0;

    fs.writeFileSync(this.logPath, "", "utf-8");
  }

  appendActionLog(tool, callerId, role, payload) {
    const record = {
      timestamp: formatIstDatetime(this.nowMs),
      tool,
      caller_id: callerId,
      role,
      payload,
    };
    fs.appendFileSync(this.logPath, `${JSON.stringify(record)}\n`, "utf-8");
  }

  nextTaskId() {
    this._taskSeq += 1;
    return `T-${String(this._taskSeq).padStart(4, "0")}`;
  }

  nextFeedbackId() {
    this._feedbackSeq += 1;
    return `FB-${String(this._feedbackSeq).padStart(4, "0")}`;
  }
}
