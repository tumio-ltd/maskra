# Maskra

> **Zero-Python, zero-telemetry, local-first visual document redaction & reversible PII semantic vault engine.**

Maskra provides sub-second offline OCR + cascade PII detection, pixel-level irreversible masking (`black_box`, `pixelate`, `blur`), cryptographic SHA-256 audit logs, and an in-memory AES-256-GCM reversible semantic vault (`[PERSON_1]`, `[ID_CARD_1]`) for Node.js, n8n workflows, and MCP-compatible AI agents.

---

## Core Packages & Open-Core Licensing Boundary

We maintain a clear, transparent **Open-Core** boundary under a unified public repository (`https://github.com/tumio-ltd/maskra`):

| Component | Package / Path | License | Scope |
| :--- | :--- | :---: | :--- |
| **Core Engine, CLI & Local HTTP Sidecar** | `maskra` (`src/core/`, `src/cli/`) | **MIT** | Offline 4-stage PII cascade, `sharp` pixel redaction, SHA-256 audit reports, `maskra serve` REST daemon, and in-memory AES-256-GCM Semantic Vault API |
| **n8n Community Node** | `n8n-nodes-maskra` ([README](packages/n8n-nodes-maskra/README.md)) | **MIT** | Zero-dependency HTTP connector (`redactImage`, `vaultRedactText`, `vaultRestoreText`) compliant with n8n Verified Community Nodes |
| **Local STDIO MCP Server** | `@maskra/mcp-server` ([README](packages/mcp-server/README.md)) | **MIT** | Zero-dependency STDIO JSON-RPC 2.0 server with strict loopback enforcement and `openWorldHint: false` |
| **Commercial Desktop Workbench** | Maskra Desktop Pro / Enterprise *(Proprietary)* | **Commercial** | Closed-source multi-page interactive PDF canvas workbench, clipboard LLM round-trip vault UI, deep QR/barcode/EXIF sanitization, and signed installers |

---

## Quick Start

### 1. CLI & Local HTTP Sidecar (`maskra`)

```bash
# Redact a single document image locally
npx -y maskra --input ./policy.jpg --output ./policy_redacted.jpg

# Start the zero-egress loopback HTTP Sidecar daemon (127.0.0.1:8787)
npx -y maskra serve --port 8787
```

Programmatic TypeScript usage:

```ts
import { getSharedMaskraPipeline } from 'maskra';
```

### 2. Local MCP Server (`@maskra/mcp-server`)

1. Keep `maskra serve --port 8787` running locally.
2. Add the zero-dependency STDIO adapter to Claude Desktop, Cursor, or VS Code MCP config:

```json
{
  "mcpServers": {
    "maskra": {
      "command": "npx",
      "args": ["-y", "@maskra/mcp-server"],
      "env": {
        "MASKRA_SIDECAR_URL": "http://127.0.0.1:8787"
      }
    }
  }
}
```

### 3. n8n Integration (`n8n-nodes-maskra`)

Install `n8n-nodes-maskra` in your self-hosted n8n instance and point **Sidecar Base URL** to your local `maskra serve` endpoint or an isolated Docker Compose network. See [packages/n8n-nodes-maskra/README.md](packages/n8n-nodes-maskra/README.md) for templates.

---

## Security & Privacy

- Zero outbound HTTP telemetry or external API calls — see [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).
- Contribution guidelines: [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Licensed under the [MIT License](LICENSE).
