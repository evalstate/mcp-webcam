# mcp-webcam

An MCP server that gives AI agents access to your webcam, screen capture, and live user-triggered **MCP Events** through a browser studio UI.

Try the hosted multi-user demo at [`https://webcam.fast-agent.ai/`](https://webcam.fast-agent.ai/) (specify your own room with `?user=<YOUR_USER_ID>`). Note: the hosted shared instance is for fun, not security — see below to run your own local copy.

## What's New in 0.3.0

- **Stateless MCP Streamable HTTP (`2026-07-28`)** with automatic stateless fallback for `2025-11-25` clients.
- **MCP Events (`io.modelcontextprotocol/events`)**:
  - Push (`events/stream` over SSE with heartbeats, replay, drop & revoke controls) and Poll (`events/poll` with cursors and backoff).
  - Two event types: `webcam.message` and `webcam.snapshot`.
  - Compact event payloads carrying snapshot references instead of inline base64 blobs, paired with the new `get_event_snapshot` tool and `webcam://events/{eventId}/snapshot` resource template.
- **Studio Dashboard**: live camera preview, device selection, freeze frame, event composer & auto-fire, plus real-time visibility into connected push streams, pollers, callers, and activity.
- **Migration note — MCP Sampling removed**: In 0.3.0, MCP Sampling (`createMessage` / `/api/process-sample`) has been removed and replaced by **MCP Events**, which works cleanly with stateless Streamable HTTP and lets agents wake on user messages and camera snapshots.

## Capabilities

### Tools

| Tool | Description |
| --- | --- |
| `capture` | Captures the current frame from the connected webcam (or the frozen frame if frozen). |
| `screenshot` | Prompts the browser tab to capture a window or screen and returns the image. |
| `get_event_snapshot` | Returns the image attached to a `webcam.message` or `webcam.snapshot` event by `eventId`. |

### Resources

- `webcam://current` — Live or frozen image from the connected webcam.
- `webcam://events/{eventId}/snapshot` — Snapshot image attached to an event.

### Events (`io.modelcontextprotocol/events`)

- `webcam.message` — Fired when the user sends a message from the web UI (optional snapshot attached).
- `webcam.snapshot` — Fired on manual snapshot or auto-fire interval (optional caption).

## Installation and Running

Runtime requires **Node.js >= 20** (development requires **Node.js >= 22.12**).

### NPX

```bash
# Interactive terminal: defaults to HTTP mode (UI at http://localhost:3333, MCP at http://localhost:3333/mcp)
npx @llmindset/mcp-webcam

# Explicit HTTP mode on a custom port
npx @llmindset/mcp-webcam --http --port 9999

# Explicit stdio mode (used automatically when stdin is piped by an MCP client)
npx @llmindset/mcp-webcam --stdio
```

When run in **stdio** mode, the web UI and `/mcp` HTTP endpoint are also served on `--port` (default `3333`) bound to `localhost`, so desktop clients and HTTP clients can share the same camera.

### CLI Options

```
mcp-webcam [--http | --stdio] [-p|--port <n>] [--host <addr>] [--user <id>] [-h] [-v] [port]
  --http            MCP over Streamable HTTP at /mcp + web UI
  -s, --streaming   Deprecated alias for --http
  --stdio           MCP over stdio + web UI on --port
  -p, --port <n>    HTTP port (default: 3333, env: PORT, or positional [port])
  --host <addr>     Bind address (default: localhost, env: BIND_HOST)
  --user <id>       Room ID for the stdio session (default: default)
  -h, --help        Show help
  -v, --version     Show version
```

### Environment Variables

| Variable | Description |
| --- | --- |
| `MCP_TRANSPORT` / `MCP_TRANSPORT_MODE` | `http`, `streaming` (alias), or `stdio`. Defaults to `http` on a TTY, `stdio` when piped. |
| `PORT` | HTTP port (default: `3333`). |
| `BIND_HOST` | Bind interface (default: `localhost`). |
| `MCP_HOST` | Public base URL (e.g. `https://webcam.fast-agent.ai`). Enables multi-user mode with auto-generated room IDs. |
| `ALLOWED_HOSTS` | Comma-separated extra allowed `Host` header hostnames. |
| `ALLOWED_ORIGINS` | Comma-separated extra allowed `Origin` header hostnames. |
| `MCP_WEBCAM_LOG` | Log level written to stderr: `debug`, `info` (default), `warn`, `error`, `silent`. |

### Docker

```bash
# Default HTTP mode on port 3333
docker run -p 3333:3333 ghcr.io/evalstate/mcp-webcam:latest

# Custom port and public host
docker run -p 8080:8080 -e PORT=8080 -e MCP_HOST=https://your-domain.com ghcr.io/evalstate/mcp-webcam:latest

# Stdio mode
docker run -i -p 3333:3333 -e MCP_TRANSPORT_MODE=stdio ghcr.io/evalstate/mcp-webcam:latest
```

## Connecting Clients

### fast-agent (MCP Events + Tools)

Start `mcp-webcam --http`, open `http://localhost:3333` in your browser, enable the camera, and connect with [`fast-agent`](https://fast-agent.ai/):

```bash
uvx fast-agent-mcp@latest go --url http://localhost:3333/mcp
```

Inside `fast-agent`:
- Run `/events list` to inspect `webcam.message` and `webcam.snapshot`.
- Run `/events subscribe <server> webcam.message` (push) or add `--poll` for polling.
- Fire a message with a snapshot from the web UI — `fast-agent` wakes on the event and calls `get_event_snapshot` to view the image.

For stdio mode in `fastagent.config.yaml`:

```yaml
mcp:
  servers:
    webcam:
      command: "npx"
      args: ["-y", "@llmindset/mcp-webcam"]
```

### Claude Code

Register the HTTP endpoint (works for both local and hosted `MCP_HOST` instances, including `?user=<id>` rooms):

```bash
claude mcp add --transport http webcam http://localhost:3333/mcp
```

For a specific multi-user room:

```bash
claude mcp add --transport http webcam "https://webcam.fast-agent.ai/mcp?user=YOUR_ROOM_ID"
```

### Claude Desktop (stdio)

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "webcam": {
      "command": "npx",
      "args": ["-y", "@llmindset/mcp-webcam"]
    }
  }
}
```

Open `http://localhost:3333` in your browser, allow camera access, and ask Claude to capture from your webcam or take a screenshot.

## Development

Requires Node.js >= 22.12.

```bash
npm install
npm run dev        # Runs server (port 3334) + Vite UI dev server
npm run typecheck  # Type-check UI, server, and config
npm run lint       # ESLint
npm test           # Vitest suite
npm run build      # Build UI (dist/ui) + server (dist/node)
```
