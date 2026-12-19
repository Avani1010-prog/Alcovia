/**
 * Zero-dependency Node.js HTTP server for the Alcovia AI assistant tool layer.
 */

import http from "node:http";
import { pathToFileURL } from "node:url";

import { ToolError, errorResponse, okResponse } from "./models.js";
import { DataStore } from "./store.js";
import { TOOL_DEFINITIONS, TOOL_HANDLERS } from "./tools.js";

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf-8");
        resolve(JSON.parse(text));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function createServer(store = new DataStore()) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/tools") {
      return sendJson(res, 200, TOOL_DEFINITIONS);
    }

    if (req.method === "POST" && pathname === "/reset") {
      store.reset();
      return sendJson(res, 200, okResponse({ reset: true }));
    }

    if (req.method === "POST" && pathname.startsWith("/tools/")) {
      const toolName = decodeURIComponent(pathname.slice("/tools/".length));
      const handler = TOOL_HANDLERS.get(toolName);
      if (!handler) {
        return sendJson(res, 200, errorResponse("not_found", `Unknown tool: '${toolName}'.`));
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 200, errorResponse("invalid_request", "Request body must be valid JSON."));
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(res, 200, errorResponse("invalid_request", "Request body must be a JSON object."));
      }

      const args = body.args === undefined || body.args === null ? {} : body.args;
      if (typeof args !== "object" || Array.isArray(args)) {
        return sendJson(res, 200, errorResponse("invalid_request", "'args' must be a JSON object."));
      }

      try {
        const data = handler(store, body.caller_id, body.role, args);
        return sendJson(res, 200, okResponse(data));
      } catch (err) {
        if (err instanceof ToolError) {
          return sendJson(res, 200, errorResponse(err.code, err.message));
        }
        return sendJson(res, 500, errorResponse("invalid_request", "Internal server error."));
      }
    }

    return sendJson(res, 404, errorResponse("not_found", `Route not found: ${req.method} ${pathname}`));
  });
}

// Start server when executed directly
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8000);
  const host = process.env.HOST ?? "0.0.0.0";
  const server = createServer();
  server.listen(port, host, () => {
    console.log(`Alcovia tool service listening on http://${host}:${port}`);
  });
}
