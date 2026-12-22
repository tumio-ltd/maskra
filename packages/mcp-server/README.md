# @maskra/mcp-server

Zero-dependency MIT Local STDIO MCP Server for [Maskra](https://github.com/tumio-ltd/maskra).

## Security & Supply-Chain Design

- **Zero Runtime Dependencies** (`dependencies: {}`): Pure Node.js >= 24 STDIO JSON-RPC 2.0 handler with zero external NPM transitive dependencies.
- **Strict Loopback Isolation**: Connects strictly to `http://127.0.0.1:8787` / `localhost` (`MASKRA_SIDECAR_URL`). Refuses non-loopback targets.
- **Explicit Tool Annotations**: All tools expose `readOnlyHint: true`, `destructiveHint: false`, and `openWorldHint: false`.

## Usage

1. Start local Maskra HTTP Sidecar:
   ```bash
   maskra serve --port 8787
   ```
2. Configure your MCP client (Claude Desktop, Cursor, VS Code):
   ```json
   {
     "mcpServers": {
       "maskra": {
         "command": "npx",
         "args": ["-y", "@maskra/mcp-server"]
       }
     }
   }
   ```

## License

MIT — see [LICENSE](./LICENSE) and [PRIVACY.md](./PRIVACY.md).
