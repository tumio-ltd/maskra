# Privacy Policy — @maskra/mcp-server

- **Zero Outbound Network Egress**: `@maskra/mcp-server` never initiates connections to external public endpoints and rejects non-loopback `MASKRA_SIDECAR_URL` configuration.
- **Zero Telemetry or Analytics**: No telemetry, usage beacons, crash uploads, or lifecycle hooks (no `postinstall` scripts) are included.
- **Volatile Local Memory Only**: Text redaction placeholders and encrypted session mappings stay strictly inside the local Maskra Sidecar's volatile memory (`AES-256-GCM`) and are never written to disk by this MCP server.
