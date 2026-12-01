# MCP Events in `mcp-webcam` (SEP-3415)

`mcp-webcam` implements the MCP Events extension (`io.modelcontextprotocol/events`, SEP-3415) over both Streamable HTTP (`2026-07-28` modern and `2025-11-25` legacy stateless fallback) and `stdio`.

## Capability

In `server/discover` and `initialize`, the server advertises:

```json
{
  "capabilities": {
    "extensions": {
      "io.modelcontextprotocol/events": {}
    }
  }
}
```

## Event Types

| Event Name | Description | Delivery Modes |
| --- | --- | --- |
| `webcam.message` | The person at the webcam sent the agent a message, optionally with a camera snapshot attached. | `poll`, `push` |
| `webcam.snapshot` | A camera frame was captured (manual or auto-fire), with an optional caption. | `poll`, `push` |

Delivery modes reflect the room's live `pollEnabled` / `pushEnabled` toggles. If both modes are disabled, `events/list` returns `events: []`.

### Payload Schema (`WebcamEventPayload`)

Event payloads **never** embed base64 image bytes (which would bloat LLM context windows). Instead, attached snapshots are stored in a bounded per-room LRU store and referenced by metadata:

```json
{
  "message": "What am I holding?",
  "user": "default",
  "source": "ui",
  "snapshot": {
    "eventId": "evt_k3f9_42",
    "mimeType": "image/jpeg",
    "width": 640,
    "height": 480,
    "bytes": 28410,
    "frozen": false,
    "capturedAt": "2026-12-01T12:00:00.000Z",
    "resourceUri": "webcam://events/evt_k3f9_42/snapshot",
    "tool": "get_event_snapshot"
  }
}
```

To inspect an attached image, call the `get_event_snapshot` tool with `{ "eventId": "evt_k3f9_42" }` (returns `ImageContent`) or read `webcam://events/evt_k3f9_42/snapshot`.

## Methods & Wire Behavior

### `events/list`
Returns `{ resultType: "complete", events: EventDescriptor[] }`. Works with absent or empty params.

### `events/poll`
- **Bootstrap:** `cursor: null` (or omitted) returns `{ resultType: "complete", events: [], cursor: "<epoch>-<seq>", truncated: false, hasMore: false, nextPollMs }`.
- **Paging:** `maxEvents` defaults to 50 (clamped `1..100`). When more events remain, `hasMore: true` and `cursor` advances to the last returned event. Poll occurrences omit per-event `cursor`.
- **Truncation:** Epoch mismatch, cursor ahead of head, evicted sequence, or `maxAgeMs` filtering sets `truncated: true`.
- **Errors:**
  - `-32023` (`NotFound`): unknown event name (`data: { kind: "event", name }`)
  - `-32026` (`Unsupported`): polling disabled (`data: { feature: "deliveryMode", value: "poll" }`)
  - `-32602` (`InvalidParams`): malformed cursor (`data: { cursor }`)
  - `-32024` (`Forbidden`): poller revoked from the dashboard (one-shot; subsequent polls succeed)
  - `-32020` (`HeaderMismatch`): modern HTTP `Mcp-Name` header does not match `params.name`

### `events/stream` (Push)
Opens an SSE stream (or stdio notification stream) and echoes the JSON-RPC request `id` verbatim in `_meta["io.modelcontextprotocol/subscriptionId"]`:

1. `notifications/events/active` — sent immediately with `{ cursor, truncated, heartbeatMs, _meta }`.
2. `notifications/events/event` — sent for replay backlog and live events with `{ eventId, name, timestamp, data, cursor, _meta }`.
3. `notifications/events/heartbeat` — sent after `heartbeatMs` of inactivity (default `15000`, clamped `1000..60000`) with `{ cursor, _meta }`.
4. `notifications/events/terminated` — sent only on **Revoke** with `{ error: { code: -32024, message: "Forbidden", data: { reason } }, _meta }`, followed by the final `{ resultType: "complete", _meta }` response.
5. **Drop** sends the final `{ resultType: "complete", _meta }` response *without* `terminated`, prompting clients to reconnect from their last cursor.
6. **Abort / `notifications/cancelled`** unregisters the stream and stops timers cleanly.

Caps: max 16 push streams per room and 512 globally (`-32025 ResourceExhausted`).

## Using with `fast-agent`

```yaml
mcp:
  servers:
    webcam:
      url: http://localhost:3333/mcp
      protocol_mode: modern
      events:
        - name: webcam.message
          wake: true
```

Or interactively:

```bash
uvx fast-agent-mcp@latest go --url http://localhost:3333/mcp
# Inside fast-agent:
# /events list
# /events subscribe localhost_3333_mcp webcam.message
```
