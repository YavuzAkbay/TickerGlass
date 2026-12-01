"""MCP server (docs/design/mcp-server.md): read-only tools for AI clients at `/api/mcp`.

`tokens` (bearer tokens) and `gate` (the request guard `AuthMiddleware` calls) are light;
`server` and `tools` import the MCP SDK and are only loaded when `MCP_ENABLED` is true.
"""
