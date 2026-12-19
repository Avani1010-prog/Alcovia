/**
 * Centralized caller authentication and student-level authorization.
 */

import { ToolError } from "./models.js";

const VALID_ROLES = new Set(["teen", "parent", "coach"]);

export function authorizeCaller(store, callerId, role) {
  if (typeof role !== "string" || !VALID_ROLES.has(role)) {
    throw new ToolError(
      "invalid_request",
      `Invalid role: ${JSON.stringify(role)}. Expected one of teen, parent, coach.`
    );
  }
  if (typeof callerId !== "string" || !callerId.trim()) {
    throw new ToolError("invalid_request", "caller_id must be a non-empty string.");
  }

  const cid = callerId.trim().toUpperCase();
  const directory =
    role === "teen" ? store.students : role === "parent" ? store.parents : store.coaches;

  if (!directory.has(cid)) {
    throw new ToolError("forbidden", `Caller ${cid} is not registered for role ${role}.`);
  }

  return { callerId: cid, role };
}

export function getAuthorizedStudentIds(store, callerId, role) {
  const auth = authorizeCaller(store, callerId, role);
  if (auth.role === "teen") {
    return [auth.callerId];
  }
  if (auth.role === "parent") {
    return [...store.parents.get(auth.callerId).student_ids];
  }
  return [...store.coaches.get(auth.callerId).student_ids];
}

export function authorizeStudentAccess(store, callerId, role, studentId) {
  const allowedIds = getAuthorizedStudentIds(store, callerId, role);

  if (studentId === undefined || studentId === null || (typeof studentId === "string" && !studentId.trim())) {
    if (allowedIds.length > 1) {
      throw new ToolError(
        "needs_clarification",
        "student_id is required because this caller has access to multiple students. " +
          "Call list_students to identify the right student_id."
      );
    }
    throw new ToolError("invalid_request", "student_id must be a non-empty string.");
  }

  if (typeof studentId !== "string") {
    throw new ToolError("invalid_request", "student_id must be a string.");
  }

  const sid = studentId.trim().toUpperCase();
  if (!allowedIds.includes(sid)) {
    throw new ToolError(
      "forbidden",
      `Caller ${callerId} (${role}) is not authorized to access student ${sid}.`
    );
  }
  if (!store.students.has(sid)) {
    throw new ToolError("not_found", `Student ${sid} was not found.`);
  }

  return sid;
}
