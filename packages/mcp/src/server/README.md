# @yolk-sdk/mcp/server

What Effect's MCP server (`effect/ai` `McpServer`) does not have.

- `mcpServerTools`: a layer that adds Yolk tools to any Effect `McpServer`: tools that run at once,
  tools that ask the user first (an approval or a form, over `2026-07-28` form elicitation), and
  tools that forward a remote server's own forms.
- `handleMcpHttpRequest`: answers one web request with a server built for it, in both protocol eras
  and without a session.

Skills, resources, prompts, stdio and shared HTTP servers come from `effect/ai`. Authentication,
credentials, once-only execution and deployment are the host's. See the package README.
