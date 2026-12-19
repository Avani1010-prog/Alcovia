/**
 * Shared error type and standard response envelope helpers.
 */

export class ToolError extends Error {
  /**
   * @param {"forbidden" | "not_found" | "invalid_request" | "needs_clarification"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}

export function okResponse(data) {
  return { ok: true, data };
}

export function errorResponse(code, message) {
  return { ok: false, error: { code, message } };
}
