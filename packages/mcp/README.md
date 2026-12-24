# mcp

The Notestead MCP server (ADR-0004). `createMcpServer` is the streamable-HTTP handler the headless supervisor mounts at `/mcp`.

## stdio: `notestead-mcp`
Runs the server over stdio against a Data API you already have (desktop Joplin's, or the headless gateway from the LAN).

| Variable | Meaning |
|---|---|
| `NOTESTEAD_DATA_API_URL` | Required. `http(s)://host[:port]`, no path, query, fragment or user info (a trailing `/` is removed). |
| `NOTESTEAD_DATA_API_TOKEN` | The Data API token. Exactly one of this and the file variable. |
| `NOTESTEAD_DATA_API_TOKEN_FILE` | A file holding the token; exactly one trailing newline is removed. |

A missing or bad value exits 64 before stdin is read, with one stderr line naming the variable (never the value). There is no start probe, so it starts
before Joplin does. stdout carries the protocol only. The bin is TypeScript run by Node's type stripping; a published package needs a JS build.
