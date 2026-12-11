// lunchmoney-mcp-cloud
//
// Thin remote wrapper around @akutishevsky/lunchmoney-mcp (MIT), which does all
// the real work against the Lunch Money v2 API. This file only:
//   - serves it over streamable HTTP under a secret URL path,
//   - keeps a limited set of tools (read everything, add and edit
//     transactions, never delete),
//   - adds GET /health and a server_status tool.

import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "@akutishevsky/lunchmoney-mcp/server";
import { initializeConfig } from "@akutishevsky/lunchmoney-mcp/config";

const require = createRequire(import.meta.url);
const UPSTREAM_VERSION = require("@akutishevsky/lunchmoney-mcp/package.json").version;

const SECRET = (process.env.MCP_SECRET || "").trim();
const TOKEN = (process.env.LUNCHMONEY_API_TOKEN || "").trim();
const PORT = Number(process.env.PORT || 8080);
const MAX_BODY_BYTES = 1024 * 1024;

if (SECRET.length < 24) {
    console.error("MCP_SECRET must be set to a random string of at least 24 characters.");
    process.exit(1);
}
if (!TOKEN) {
    console.error("LUNCHMONEY_API_TOKEN must be set.");
    process.exit(1);
}

const config = initializeConfig(TOKEN);
// For tests only: point the server at Lunch Money's mock API instead of real data.
if (process.env.LUNCHMONEY_USE_MOCK === "true") {
    config.baseUrl = "https://mock.lunchmoney.dev/v2";
}
const DATA_SOURCE = config.baseUrl.includes("mock.") ? "mock (test data)" : "live";

// Write tools that stay enabled. Every get_* tool is kept as well.
// Anything else the upstream package registers is removed: all delete_* and
// remove_* tools, account edits and settings changes, balance-history edits, crypto
// edits, and the file-attachment upload (it reads the server's filesystem).
const WRITE_TOOLS = new Set([
    "create_transactions",
    "update_transaction",
    "update_transactions_bulk",
    "split_transaction",
    "unsplit_transaction",
    "create_transaction_group",
    "create_category",
    "update_category",
    "create_tag",
    "update_tag",
    "trigger_plaid_fetch",
    "create_manual_account",
]);

const isAllowed = (name) => name.startsWith("get_") || WRITE_TOOLS.has(name);

function buildServer() {
    const server = createServer(UPSTREAM_VERSION);
    const registered = server._registeredTools;
    if (!registered || typeof registered !== "object") {
        // Fail closed: without the tool registry the limits cannot be enforced.
        throw new Error("Cannot read the tool registry of the MCP SDK; refusing to start.");
    }
    for (const name of Object.keys(registered)) {
        if (!isAllowed(name)) delete registered[name];
    }
    const enabled = Object.keys(registered).sort();

    server.registerTool(
        "server_status",
        {
            description:
                "Check that this server can reach Lunch Money and list which tools are enabled. " +
                "This server can read everything, add or edit transactions, categories and tags, and create manual accounts; " +
                "it cannot delete anything or change existing accounts, budgets or settings.",
            annotations: { readOnlyHint: true },
        },
        async () => {
            let auth;
            try {
                const response = await fetch(`${config.baseUrl}/me`, {
                    headers: { Authorization: `Bearer ${TOKEN}` },
                    signal: AbortSignal.timeout(15000),
                });
                auth = response.ok ? "ok" : `failed (HTTP ${response.status})`;
            } catch (error) {
                auth = `failed (${error?.name || "network error"})`;
            }
            const status = {
                lunch_money_auth: auth,
                data_source: DATA_SOURCE,
                access: "read + limited write, no deletions",
                upstream: `@akutishevsky/lunchmoney-mcp ${UPSTREAM_VERSION}`,
                write_tools: enabled.filter((n) => WRITE_TOOLS.has(n)),
                read_tools: enabled.filter((n) => !WRITE_TOOLS.has(n)),
            };
            return { content: [{ type: "text", text: JSON.stringify(status, null, 2) }] };
        },
    );
    return server;
}

// Build once at startup so a broken install fails the deploy instead of the first request.
buildServer();

const digest = (value) => createHash("sha256").update(value).digest();
const MCP_PATH_DIGEST = digest(`/${SECRET}/mcp`);
const isMcpPath = (pathname) => timingSafeEqual(digest(pathname), MCP_PATH_DIGEST);

function send(res, status, body, headers = {}) {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...headers });
    res.end(body);
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(Object.assign(new Error("too large"), { status: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                reject(Object.assign(new Error("bad json"), { status: 400 }));
            }
        });
        req.on("error", reject);
    });
}

const httpServer = http.createServer(async (req, res) => {
    let pathname;
    try {
        pathname = new URL(req.url, "http://localhost").pathname;
    } catch {
        return send(res, 404, "Not found");
    }

    if (pathname === "/health" && (req.method === "GET" || req.method === "HEAD")) {
        return send(res, 200, "ok");
    }
    // Everything except the secret path looks like an empty server.
    if (!isMcpPath(pathname)) {
        return send(res, 404, "Not found");
    }
    if (req.method !== "POST") {
        return send(res, 405, "Method not allowed", { allow: "POST" });
    }

    try {
        const body = await readJson(req);
        // Stateless: a fresh server and transport per request, nothing kept in memory.
        const server = buildServer();
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
        });
        res.on("close", () => {
            transport.close().catch(() => {});
            server.close().catch(() => {});
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
    } catch (error) {
        // Never log the URL: it contains the secret.
        console.error(`request failed: ${error?.message || error}`);
        if (!res.headersSent) send(res, error?.status || 500, "Request failed");
    }
});

httpServer.listen(PORT, "0.0.0.0", () => {
    console.error(`lunchmoney-mcp-cloud listening on port ${PORT} (data source: ${DATA_SOURCE})`);
});

const shutdown = () => httpServer.close(() => process.exit(0));
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
