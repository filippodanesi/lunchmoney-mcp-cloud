# lunchmoney-mcp-cloud

A self-hosted remote MCP server for [Lunch Money](https://lunchmoney.app), so Claude on web, desktop and mobile can read your finances and add or recategorize transactions.

It is a thin wrapper around **[lunchmoney-mcp](https://github.com/akutishevsky/lunchmoney-mcp)** by Anton Kutishevskyi (MIT), which implements the tools against the Lunch Money v2 API. All credit for the actual integration goes to that project. This repository only adds what is needed to run it as a private remote connector:

- streamable HTTP under a secret URL path (everything else returns 404)
- a reduced tool set: read everything, limited write, no deletions
- `GET /health` for the platform healthcheck
- a `server_status` tool

## What Claude can and cannot do

| Area | Allowed |
|---|---|
| Read | Everything: transactions, categories, tags, accounts, budgets, recurring items, balance history |
| Transactions | Add, edit, recategorize, bulk edit, split, unsplit, group |
| Categories and tags | Create and edit |
| Accounts | Create manual accounts |
| Bank sync | Trigger a refresh of connected accounts |
| **Not available** | Any delete, budget changes, edits to existing accounts, settings, balance-history edits, crypto edits, file uploads |

The limits are enforced in `server.mjs` with an allowlist: tools that are not listed there are removed before the server starts answering. A new tool added upstream stays disabled until it is added to the list.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `MCP_SECRET` | yes | Random string, at least 24 characters. It is part of the connector URL and acts as the password. |
| `LUNCHMONEY_API_TOKEN` | yes | Personal API token from <https://my.lunchmoney.app/developers>. |
| `PORT` | no | Set automatically by Railway. Defaults to 8080. |
| `LUNCHMONEY_USE_MOCK` | no | `true` points the server at Lunch Money's mock API (test data). For testing only. |

Generate a secret with:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Deploy on Railway

1. Create a service from this repository. Railway builds the `Dockerfile`.
2. Add `MCP_SECRET` and `LUNCHMONEY_API_TOKEN` under Variables.
3. Generate a public domain under Settings > Networking.
4. Set the healthcheck path to `/health`.

## Connect to Claude

In Claude: Customize > Connectors > Add custom connector, sign-in method "No sign-in", URL:

```
https://<your-domain>/<MCP_SECRET>/mcp
```

Anyone who has this URL can read and edit your Lunch Money data. Treat it like a password. To revoke access, change `MCP_SECRET` and redeploy, or revoke the API token in Lunch Money.

## Run locally

```
npm ci
MCP_SECRET=<secret> LUNCHMONEY_API_TOKEN=<token> node server.mjs
```

## Notes

- The Lunch Money v2 API is still published as alpha, so upstream behaviour can change. The upstream package is pinned to an exact version in `package.json`.
- The server is stateless and stores nothing: every request goes straight to the Lunch Money API.
- The secret path is never logged.

## Credits and license

- [lunchmoney-mcp](https://github.com/akutishevsky/lunchmoney-mcp) by Anton Kutishevskyi, MIT License.
- [Lunch Money](https://lunchmoney.app) and its API belong to Lunch Money. This project is not affiliated with or endorsed by them.

The wrapper code in this repository is released under the MIT License.
