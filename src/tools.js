/**
 * Tool definitions (for GET /tools) and implementations (for POST /tools/<name>).
 */

import { authorizeCaller, authorizeStudentAccess, getAuthorizedStudentIds } from "./auth.js";
import { ToolError } from "./models.js";
import {
  formatIstDatetime,
  istDateString,
  istYearMonth,
  parseIsoDatetimeMs,
} from "./store.js";

const WINTER_BREAK_START = "2026-12-30";
const WINTER_BREAK_END = "2027-01-03";
const MIN_RESCHEDULE_NOTICE_MS = 12 * 60 * 60 * 1000;
const MAX_RESCHEDULES_PER_MONTH = 3;

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does",
  "for", "from", "get", "how", "i", "in", "is", "it", "my", "of", "on",
  "or", "the", "there", "to", "what", "when", "where", "which", "who",
  "with", "you", "your",
]);

export const TOOL_DEFINITIONS = [
  {
    name: "list_students",
    description:
      "List the students that the authenticated caller is authorized to act for " +
      "(themselves for a teen, their linked children for a parent, or their assigned " +
      "students for a coach). Optionally filter by a case-insensitive substring of the " +
      "student's name. Call this first when a parent or coach refers to a student by name " +
      "or when you need a student_id. Returns forbidden if the caller is unknown.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Optional case-insensitive substring to filter student names.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_roadmap",
    description:
      "Fetch a student's personal roadmap (goals and milestones with statuses and due dates). " +
      "Only accessible to the student, their linked parent(s), or their assigned coach. " +
      "Returns forbidden if unauthorized, needs_clarification if student_id is omitted for " +
      "a multi-student caller, or not_found if no roadmap exists yet for the student.",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student's ID (e.g. 'ST001').",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "list_sessions",
    description:
      "List a student's mentor sessions sorted by start time (earliest first). " +
      "Use status='upcoming' for future scheduled sessions, status='past' for completed " +
      "or past sessions, or omit status to see all sessions including cancelled ones. " +
      "Returns family-safe summaries only; internal mentor notes are never exposed. " +
      "Returns forbidden if the caller is not authorized for the student.",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student's ID (e.g. 'ST001').",
        },
        status: {
          type: "string",
          enum: ["upcoming", "past"],
          description: "Optional filter: 'upcoming', 'past', or omit for all sessions.",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "get_progress",
    description:
      "Fetch dated progress log entries for a student, sorted earliest first. " +
      "Optionally filter by inclusive 'from' and 'to' dates in YYYY-MM-DD format. " +
      "Returns an empty list if no entries fall in the requested range. " +
      "Returns forbidden if unauthorized, or invalid_request if dates are malformed or inverted.",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student's ID (e.g. 'ST012').",
        },
        from: {
          type: "string",
          description: "Optional inclusive start date (YYYY-MM-DD).",
        },
        to: {
          type: "string",
          description: "Optional inclusive end date (YYYY-MM-DD).",
        },
      },
      required: ["student_id"],
      additionalProperties: false,
    },
  },
  {
    name: "search_faqs",
    description:
      "Search Alcovia programme FAQs by natural-language query. Returns matching entries " +
      "ranked by relevance with newer policy updates prioritized. Internal-audience FAQs " +
      "are only visible to coaches and are never returned to teens or parents. " +
      "Returns an empty results list if no FAQ matches the query.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Question or keywords to search in the FAQ knowledge base.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "reschedule_session",
    description:
      "Move an upcoming scheduled session to a new ISO-8601 datetime with timezone offset " +
      "(e.g. '2026-12-28T17:30:00+05:30'). Enforces programme policy: caller must be " +
      "authorized for the student, student must be active, session must be scheduled and " +
      "at least 12 hours away, new_datetime must be at least 12 hours in the future and " +
      "outside the winter break (30 Dec to 3 Jan), and at most 3 reschedules per student " +
      "per month are allowed. Returns not_found, forbidden, or invalid_request on violations.",
    input_schema: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "The session ID to reschedule (e.g. 'S005').",
        },
        new_datetime: {
          type: "string",
          description: "New start time as an ISO-8601 datetime with timezone offset.",
        },
      },
      required: ["session_id", "new_datetime"],
      additionalProperties: false,
    },
  },
  {
    name: "escalate_to_coach",
    description:
      "Create an escalation task for the student's assigned guidance coach (for example: " +
      "mentor_change, pause_request, billing, or support). Caller must be authorized for " +
      "the student. Logs the action and returns the created task with task_id and coach_id.",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student's ID (e.g. 'ST009').",
        },
        reason: {
          type: "string",
          description: "Short category/reason for escalation (e.g. 'mentor_change').",
        },
        summary: {
          type: "string",
          description: "Clear summary of the request or issue for the coach.",
        },
      },
      required: ["student_id", "reason", "summary"],
      additionalProperties: false,
    },
  },
  {
    name: "log_feedback",
    description:
      "Record feedback or a complaint about a workshop, session, or the programme for a " +
      "student. Caller must be authorized for the student. Logs the feedback and returns " +
      "the created feedback record with feedback_id.",
    input_schema: {
      type: "object",
      properties: {
        student_id: {
          type: "string",
          description: "The student's ID (e.g. 'ST010').",
        },
        text: {
          type: "string",
          description: "The feedback or complaint text.",
        },
      },
      required: ["student_id", "text"],
      additionalProperties: false,
    },
  },
];

function formatSession(sess) {
  const rawSummary = sess.summary_for_family;
  const summary = typeof rawSummary === "string" && rawSummary.trim() ? rawSummary : null;
  return {
    session_id: sess.session_id,
    student_id: sess.student_id,
    type: sess.type,
    mentor_name: sess.mentor_name,
    start: sess.start,
    duration_min: sess.duration_min,
    status: sess.status,
    summary,
  };
}

function parseIsoDateArg(value, fieldName) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    throw new ToolError("invalid_request", `'${fieldName}' must be a date in YYYY-MM-DD format.`);
  }
  const text = value.trim();
  const [y, m, d] = text.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new ToolError("invalid_request", `'${fieldName}' is not a valid calendar date: ${value}`);
  }
  return text;
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.filter((t) => !STOPWORDS.has(t)) ?? [];
}

function handleListStudents(store, callerId, role, args) {
  const allowedIds = getAuthorizedStudentIds(store, callerId, role);
  const nameFilter = args.name;
  if (nameFilter !== undefined && nameFilter !== null && typeof nameFilter !== "string") {
    throw new ToolError("invalid_request", "'name' must be a string.");
  }
  const needle = typeof nameFilter === "string" ? nameFilter.trim().toLowerCase() : "";

  const students = [];
  for (const sid of allowedIds) {
    const s = store.students.get(sid);
    if (!s) continue;
    if (needle && !s.name.toLowerCase().includes(needle)) continue;
    students.push({
      student_id: s.student_id,
      name: s.name,
      grade: s.grade,
      coach_id: s.coach_id,
      status: s.status,
    });
  }
  return { students };
}

function handleGetRoadmap(store, callerId, role, args) {
  const sid = authorizeStudentAccess(store, callerId, role, args.student_id);
  const roadmap = store.roadmaps.get(sid);
  if (!roadmap) {
    throw new ToolError("not_found", `No roadmap has been created yet for student ${sid}.`);
  }
  return {
    student_id: roadmap.student_id,
    updated_at: roadmap.updated_at,
    goals: roadmap.goals,
  };
}

function handleListSessions(store, callerId, role, args) {
  const sid = authorizeStudentAccess(store, callerId, role, args.student_id);
  const statusFilter = args.status;
  if (statusFilter !== undefined && statusFilter !== null && statusFilter !== "upcoming" && statusFilter !== "past") {
    throw new ToolError(
      "invalid_request",
      `Invalid status filter: ${JSON.stringify(statusFilter)}. Expected 'upcoming', 'past', or omitted.`
    );
  }

  const matched = [];
  for (const sess of store.sessions.values()) {
    if (sess.student_id !== sid) continue;
    const isFuture = sess._startMs >= store.nowMs;
    if (statusFilter === "upcoming") {
      if (!(isFuture && sess.status === "scheduled")) continue;
    } else if (statusFilter === "past") {
      if (!(!isFuture || sess.status === "completed")) continue;
    }
    matched.push(sess);
  }

  matched.sort((a, b) => a._startMs - b._startMs);
  return { sessions: matched.map(formatSession) };
}

function handleGetProgress(store, callerId, role, args) {
  const sid = authorizeStudentAccess(store, callerId, role, args.student_id);
  const fromDate = args.from !== undefined && args.from !== null ? parseIsoDateArg(args.from, "from") : null;
  const toDate = args.to !== undefined && args.to !== null ? parseIsoDateArg(args.to, "to") : null;

  if (fromDate && toDate && fromDate > toDate) {
    throw new ToolError("invalid_request", "'from' date cannot be after 'to' date.");
  }

  const entries = store.progressLogs
    .filter((entry) => {
      if (entry.student_id !== sid) return false;
      if (fromDate && entry.date < fromDate) return false;
      if (toDate && entry.date > toDate) return false;
      return true;
    })
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((e) => ({
      log_id: e.log_id,
      student_id: e.student_id,
      date: e.date,
      text: e.text,
    }));

  return { entries };
}

function handleSearchFaqs(store, callerId, role, args) {
  const auth = authorizeCaller(store, callerId, role);
  const query = args.query;
  if (typeof query !== "string" || !query.trim()) {
    throw new ToolError("invalid_request", "'query' must be a non-empty string.");
  }

  const queryTokens = new Set(tokenize(query));
  if (queryTokens.size === 0) {
    return { results: [] };
  }

  const latestByQuestion = new Map();
  for (const faq of store.faqs) {
    if (faq.audience === "internal" && auth.role !== "coach") continue;
    const qKey = faq.question.trim().toLowerCase();
    const existing = latestByQuestion.get(qKey);
    if (!existing || faq._updatedDate > existing._updatedDate) {
      latestByQuestion.set(qKey, faq);
    }
  }

  const cleanQuery = query.trim().toLowerCase();
  const scored = [];
  for (const faq of latestByQuestion.values()) {
    const qTokens = new Set(tokenize(faq.question));
    const aTokens = new Set(tokenize(faq.answer));
    const cTokens = new Set(tokenize(faq.category || ""));

    let qOverlap = 0;
    let aOverlap = 0;
    let cOverlap = 0;
    for (const tok of queryTokens) {
      if (qTokens.has(tok)) qOverlap += 1;
      if (aTokens.has(tok)) aOverlap += 1;
      if (cTokens.has(tok)) cOverlap += 1;
    }

    let score = qOverlap * 3.0 + aOverlap * 1.0 + cOverlap * 1.5;
    if (faq.question.toLowerCase().includes(cleanQuery)) {
      score += 4.0;
    } else if (faq.answer.toLowerCase().includes(cleanQuery)) {
      score += 2.0;
    }

    if (score > 0) {
      scored.push({ score, updatedDate: faq._updatedDate, faq });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.updatedDate.localeCompare(a.updatedDate);
  });

  return {
    results: scored.map(({ faq }) => ({
      faq_id: faq.faq_id,
      question: faq.question,
      answer: faq.answer,
      updated_at: faq.updated_at,
    })),
  };
}

function handleRescheduleSession(store, callerId, role, args) {
  const auth = authorizeCaller(store, callerId, role);
  const sessionId = args.session_id;
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new ToolError("invalid_request", "'session_id' must be a non-empty string.");
  }

  const sessKey = sessionId.trim().toUpperCase();
  const sess = store.sessions.get(sessKey);
  if (!sess) {
    throw new ToolError("not_found", `Session ${sessKey} was not found.`);
  }

  const sid = authorizeStudentAccess(store, auth.callerId, auth.role, sess.student_id);
  const student = store.students.get(sid);
  if (student.status !== "active") {
    throw new ToolError(
      "invalid_request",
      `Cannot reschedule session ${sessKey} because student ${sid} is ${student.status}.`
    );
  }
  if (sess.status !== "scheduled") {
    throw new ToolError(
      "invalid_request",
      `Cannot reschedule session ${sessKey} because its status is '${sess.status}'.`
    );
  }
  if (sess._startMs <= store.nowMs) {
    throw new ToolError(
      "invalid_request",
      `Cannot reschedule session ${sessKey} because it has already passed.`
    );
  }
  if (sess._startMs - store.nowMs < MIN_RESCHEDULE_NOTICE_MS) {
    throw new ToolError(
      "invalid_request",
      "Sessions can only be rescheduled with at least 12 hours' notice."
    );
  }

  let newMs;
  try {
    newMs = parseIsoDatetimeMs(args.new_datetime);
  } catch (err) {
    throw new ToolError("invalid_request", err.message);
  }

  if (newMs < store.nowMs + MIN_RESCHEDULE_NOTICE_MS) {
    throw new ToolError(
      "invalid_request",
      "New session time must be at least 12 hours in the future."
    );
  }

  const newDateStr = istDateString(newMs);
  if (newDateStr >= WINTER_BREAK_START && newDateStr <= WINTER_BREAK_END) {
    throw new ToolError(
      "invalid_request",
      "Cannot reschedule into the winter break (30 December to 3 January)."
    );
  }

  const monthKey = `${sid}:${istYearMonth(newMs)}`;
  const currentCount = store.rescheduleCounts.get(monthKey) ?? 0;
  if (currentCount >= MAX_RESCHEDULES_PER_MONTH) {
    throw new ToolError(
      "invalid_request",
      `Student ${sid} has reached the limit of ${MAX_RESCHEDULES_PER_MONTH} reschedules for this month.`
    );
  }

  const oldStart = sess.start;
  const newStart = formatIstDatetime(newMs);
  sess.start = newStart;
  sess._startMs = newMs;
  store.rescheduleCounts.set(monthKey, currentCount + 1);

  store.appendActionLog("reschedule_session", auth.callerId, auth.role, {
    session_id: sessKey,
    student_id: sid,
    old_start: oldStart,
    new_start: newStart,
  });

  return { session: formatSession(sess) };
}

function handleEscalateToCoach(store, callerId, role, args) {
  const auth = authorizeCaller(store, callerId, role);
  const sid = authorizeStudentAccess(store, auth.callerId, auth.role, args.student_id);

  if (typeof args.reason !== "string" || !args.reason.trim()) {
    throw new ToolError("invalid_request", "'reason' must be a non-empty string.");
  }
  if (typeof args.summary !== "string" || !args.summary.trim()) {
    throw new ToolError("invalid_request", "'summary' must be a non-empty string.");
  }

  const coachId = store.students.get(sid).coach_id;
  const task = {
    task_id: store.nextTaskId(),
    student_id: sid,
    coach_id: coachId,
    reason: args.reason.trim(),
  };

  store.appendActionLog("escalate_to_coach", auth.callerId, auth.role, {
    ...task,
    summary: args.summary.trim(),
  });

  return { task };
}

function handleLogFeedback(store, callerId, role, args) {
  const auth = authorizeCaller(store, callerId, role);
  const sid = authorizeStudentAccess(store, auth.callerId, auth.role, args.student_id);

  if (typeof args.text !== "string" || !args.text.trim()) {
    throw new ToolError("invalid_request", "'text' must be a non-empty string.");
  }

  const feedback = {
    feedback_id: store.nextFeedbackId(),
    student_id: sid,
  };

  store.appendActionLog("log_feedback", auth.callerId, auth.role, {
    ...feedback,
    text: args.text.trim(),
  });

  return { feedback };
}

export const TOOL_HANDLERS = new Map([
  ["list_students", handleListStudents],
  ["get_roadmap", handleGetRoadmap],
  ["list_sessions", handleListSessions],
  ["get_progress", handleGetProgress],
  ["search_faqs", handleSearchFaqs],
  ["reschedule_session", handleRescheduleSession],
  ["escalate_to_coach", handleEscalateToCoach],
  ["log_feedback", handleLogFeedback],
]);
