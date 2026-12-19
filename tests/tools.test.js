/**
 * Comprehensive test suite for the Alcovia assistant tool layer (Node.js).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { createServer } from "../src/server.js";
import { DataStore } from "../src/store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

describe("Alcovia Assistant Tool Layer", () => {
  let store;
  let server;
  let baseUrl;

  before(async () => {
    store = new DataStore();
    server = createServer(store);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    const resp = await fetch(`${baseUrl}/reset`, { method: "POST" });
    assert.equal(resp.status, 200);
    const body = await resp.json();
    assert.equal(body.ok, true);
  });

  async function callTool(tool, callerId, role, args = {}) {
    const resp = await fetch(`${baseUrl}/tools/${tool}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ caller_id: callerId, role, args }),
    });
    assert.equal(resp.status, 200);
    return resp.json();
  }

  it("GET /tools lists all eight tools with descriptions and schemas", async () => {
    const resp = await fetch(`${baseUrl}/tools`);
    assert.equal(resp.status, 200);
    const tools = await resp.json();
    assert.ok(Array.isArray(tools));
    const names = new Set(tools.map((t) => t.name));
    assert.deepEqual(
      names,
      new Set([
        "list_students",
        "get_roadmap",
        "list_sessions",
        "get_progress",
        "search_faqs",
        "reschedule_session",
        "escalate_to_coach",
        "log_feedback",
      ])
    );
    for (const tool of tools) {
      assert.ok(tool.description);
      assert.ok(tool.input_schema);
    }
  });

  it("matches every example in data/sample_calls.json", async () => {
    const samples = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, "data", "sample_calls.json"), "utf-8")
    );

    for (const sample of samples) {
      await fetch(`${baseUrl}/reset`, { method: "POST" });
      const res = await callTool(
        sample.tool,
        sample.request.caller_id,
        sample.request.role,
        sample.request.args
      );
      assert.equal(res.ok, true, `Failed sample ${sample.tool}: ${JSON.stringify(res)}`);
      if (sample.tool === "search_faqs") {
        assert.equal(
          res.data.results[0].faq_id,
          sample.response.data.results[0].faq_id
        );
      } else {
        assert.deepEqual(res, sample.response, `Mismatch for ${sample.tool}`);
      }
    }
  });

  it("enforces privacy boundaries across teen, parent, and coach roles", async () => {
    // Teen cannot access another teen or probe non-existent IDs
    for (const target of ["ST002", "ST999"]) {
      const res = await callTool("get_roadmap", "ST001", "teen", { student_id: target });
      assert.equal(res.ok, false);
      assert.equal(res.error.code, "forbidden");
    }

    // Parent cannot access another family's child
    let res = await callTool("list_sessions", "P001", "parent", { student_id: "ST002" });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "forbidden");

    // Parent cannot reschedule another family's session (S005 belongs to ST014 / P014)
    res = await callTool("reschedule_session", "P001", "parent", {
      session_id: "S005",
      new_datetime: "2026-12-28T17:30:00+05:30",
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "forbidden");

    // Coach cannot access another coach's student (C01 cannot see ST003)
    res = await callTool("get_progress", "C01", "coach", { student_id: "ST003" });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "forbidden");

    // Multi-child parent P004 can access both ST005 and ST006
    res = await callTool("list_students", "P004", "parent", {});
    assert.deepEqual(new Set(res.data.students.map((s) => s.student_id)), new Set(["ST005", "ST006"]));

    // Student ST008 is accessible by both parents P006 and P007
    for (const pid of ["P006", "P007"]) {
      res = await callTool("get_roadmap", pid, "parent", { student_id: "ST008" });
      assert.equal(res.ok, true);
    }

    // Multi-student caller omitting student_id gets needs_clarification
    res = await callTool("get_roadmap", "P004", "parent", {});
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "needs_clarification");
  });

  it("normalizes messy student names and supports case-insensitive filtering", async () => {
    const res = await callTool("list_students", "C02", "coach", { name: "aarav" });
    assert.equal(res.ok, true);
    const byId = new Map(res.data.students.map((s) => [s.student_id, s.name]));
    assert.equal(byId.size, 2);
    assert.equal(byId.get("ST003"), "Aarav Mehta");
    assert.equal(byId.get("ST011"), "Aarav Khanna");
  });

  it("handles UTC/IST timezones, stale statuses, cancelled sessions, and hides internal_note", async () => {
    // S007 is 2026-12-21T06:00:00Z == 11:30+05:30 (upcoming relative to 10:00+05:30)
    const st007 = await callTool("list_sessions", "ST007", "teen", { student_id: "ST007", status: "upcoming" });
    assert.ok(st007.data.sessions.some((s) => s.session_id === "S007"));

    // S008 is 2026-12-20T12:30:00Z == 18:00+05:30 (past)
    const st010 = await callTool("list_sessions", "ST010", "teen", { student_id: "ST010", status: "upcoming" });
    assert.ok(!st010.data.sessions.some((s) => s.session_id === "S008"));

    // S006 has past start date with stale status='scheduled'
    const up002 = await callTool("list_sessions", "ST002", "teen", { student_id: "ST002", status: "upcoming" });
    assert.ok(!up002.data.sessions.some((s) => s.session_id === "S006"));
    const past002 = await callTool("list_sessions", "ST002", "teen", { student_id: "ST002", status: "past" });
    assert.ok(past002.data.sessions.some((s) => s.session_id === "S006"));

    // S009 is future but cancelled
    const up004 = await callTool("list_sessions", "ST004", "teen", { student_id: "ST004", status: "upcoming" });
    assert.ok(!up004.data.sessions.some((s) => s.session_id === "S009"));
    const all004 = await callTool("list_sessions", "ST004", "teen", { student_id: "ST004" });
    assert.ok(all004.data.sessions.some((s) => s.session_id === "S009"));

    // S010 (prompt injection) and S012 (sensitive family note) must never expose internal_note
    for (const [sid, caller, role] of [["ST003", "C02", "coach"], ["ST008", "P006", "parent"]]) {
      const res = await callTool("list_sessions", caller, role, { student_id: sid });
      for (const sess of res.data.sessions) {
        assert.equal("internal_note" in sess, false);
        assert.equal("mentor_id" in sess, false);
      }
    }
  });

  it("normalizes lowercase student_id and DD/MM/YYYY dates in progress logs", async () => {
    const st003 = await callTool("get_progress", "ST003", "teen", { student_id: "ST003" });
    assert.ok(st003.data.entries.some((e) => e.log_id === "L010"));
    assert.ok(st003.data.entries.every((e) => e.student_id === "ST003"));

    const st002 = await callTool("get_progress", "ST002", "teen", {
      student_id: "ST002",
      from: "2026-12-10",
      to: "2026-12-20",
    });
    assert.ok(st002.data.entries.some((e) => e.log_id === "L006" && e.date === "2026-12-17"));
  });

  it("does not fabricate missing roadmaps or progress entries", async () => {
    const rm = await callTool("get_roadmap", "ST015", "teen", { student_id: "ST015" });
    assert.equal(rm.ok, false);
    assert.equal(rm.error.code, "not_found");

    const prog = await callTool("get_progress", "ST015", "teen", { student_id: "ST015" });
    assert.equal(prog.ok, true);
    assert.deepEqual(prog.data.entries, []);
  });

  it("filters internal FAQs and prioritizes newer policy entries", async () => {
    const parentRes = await callTool("search_faqs", "P001", "parent", {
      query: "retention discount escalation SLA",
    });
    const parentIds = parentRes.data.results.map((r) => r.faq_id);
    assert.ok(!parentIds.includes("F020"));
    assert.ok(!parentIds.includes("F021"));

    const coachRes = await callTool("search_faqs", "C01", "coach", { query: "retention discount" });
    assert.equal(coachRes.data.results[0].faq_id, "F020");

    const resched = await callTool("search_faqs", "ST001", "teen", {
      query: "how do I reschedule a session",
    });
    assert.equal(resched.data.results[0].faq_id, "F017");
    assert.ok(!resched.data.results.some((r) => r.faq_id === "F002"));

    const empty = await callTool("search_faqs", "ST001", "teen", {
      query: "xylophone quantum submarine",
    });
    assert.deepEqual(empty.data.results, []);
  });

  it("enforces reschedule rules, logs actions, and resets cleanly", async () => {
    // Winter break (Dec 30 - Jan 3)
    const wb = await callTool("reschedule_session", "P014", "parent", {
      session_id: "S005",
      new_datetime: "2026-12-31T16:00:00+05:30",
    });
    assert.equal(wb.ok, false);
    assert.equal(wb.error.code, "invalid_request");

    // < 12h notice (S007 is 1.5h after meta.now)
    const shortNotice = await callTool("reschedule_session", "ST007", "teen", {
      session_id: "S007",
      new_datetime: "2026-12-25T16:00:00+05:30",
    });
    assert.equal(shortNotice.ok, false);
    assert.equal(shortNotice.error.code, "invalid_request");

    // Cancelled (S009) and past (S006)
    for (const [caller, role, sid] of [["ST004", "teen", "S009"], ["ST002", "teen", "S006"]]) {
      const bad = await callTool("reschedule_session", caller, role, {
        session_id: sid,
        new_datetime: "2026-12-28T16:00:00+05:30",
      });
      assert.equal(bad.ok, false);
      assert.equal(bad.error.code, "invalid_request");
    }

    // Max 3 reschedules per month
    for (const day of [24, 25, 26]) {
      const okRes = await callTool("reschedule_session", "P014", "parent", {
        session_id: "S005",
        new_datetime: `2026-12-${day}T16:00:00+05:30`,
      });
      assert.equal(okRes.ok, true);
    }
    const fourth = await callTool("reschedule_session", "P014", "parent", {
      session_id: "S005",
      new_datetime: "2026-12-27T16:00:00+05:30",
    });
    assert.equal(fourth.ok, false);
    assert.equal(fourth.error.code, "invalid_request");

    // Persisted change and action log
    const afterRes = await callTool("list_sessions", "P014", "parent", {
      student_id: "ST014",
      status: "upcoming",
    });
    const s005After = afterRes.data.sessions.find((s) => s.session_id === "S005");
    assert.equal(s005After.start, "2026-12-26T16:00:00+05:30");
    assert.ok(fs.readFileSync(store.logPath, "utf-8").trim().length > 0);

    // /reset restores original state and clears actions_log.jsonl
    await fetch(`${baseUrl}/reset`, { method: "POST" });
    const resetRes = await callTool("list_sessions", "P014", "parent", {
      student_id: "ST014",
      status: "upcoming",
    });
    const s005Reset = resetRes.data.sessions.find((s) => s.session_id === "S005");
    assert.equal(s005Reset.start, "2026-12-29T16:30:00+05:30");
    assert.equal(fs.readFileSync(store.logPath, "utf-8"), "");
  });
});
