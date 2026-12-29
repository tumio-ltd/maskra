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

### 3. Zero-Egress Docker Sidecar (`ghcr.io/tumio-ltd/maskra-sidecar`)

Run the hardened, zero-egress HTTP Sidecar container (`linux/amd64`, ~301 MB) with [docker-compose.sidecar.yml](docker-compose.sidecar.yml):

```bash
export MASKRA_SIDECAR_TOKEN="replace-with-a-strong-random-token"
docker compose -f docker-compose.sidecar.yml up -d
```

#### Environment Variables

| Variable | Component | Required | Default | Description |
| :--- | :--- | :---: | :--- | :--- |
| `MASKRA_SIDECAR_TOKEN` | Sidecar / MCP | **Yes** *(when `--allow-remote` / Docker)* | *(none)* | Shared Bearer token required whenever binding beyond `127.0.0.1` (`--allow-remote`, default in `Dockerfile.sidecar`). Leave unset only for localhost-only CLI development. |
| `MASKRA_MODEL_DIR` | Sidecar / CLI | Optional *(required for `/v1/redact` OCR)* | `/app/models` *(in image)* | Directory containing offline OCR artifacts (`ocr_det.onnx`, `ocr_rec.onnx`, `ppocr_keys_v1.txt`). **Text Vault endpoints (`/v1/vault/redact`, `/v1/vault/restore`) work out of the box without OCR models.** |
| `MASKRA_SIDECAR_URL` | `@maskra/mcp-server` | Optional | `http://127.0.0.1:8787` | Loopback-only Sidecar URL for the local STDIO MCP server (non-loopback URLs are rejected). |
| `MASKRA_CORS_ALLOW_ORIGINS` | Sidecar | Optional | *(disabled)* | Comma-separated allowlist of origins for browser/local workbench CORS requests. |
| `MASKRA_SECURE_LOG` | Core / Sidecar | Optional | `0` | Set to `1` to enable strict PII scrubbing on diagnostic log output. |
| `NODE_ENV` | Sidecar | Optional | `production` *(in image)* | Standard Node.js runtime mode; already set inside `Dockerfile.sidecar`. |

### 4. n8n Integration (`n8n-nodes-maskra`)

Install `n8n-nodes-maskra` in your self-hosted n8n instance and point **Sidecar Base URL** to your local `maskra serve` endpoint (`http://127.0.0.1:8787`) or isolated Docker Compose service (`http://maskra-sidecar:8787`). See [packages/n8n-nodes-maskra/README.md](packages/n8n-nodes-maskra/README.md) for authentication details, environment notes, and 5 ready-to-import English workflow templates.

---

## Security & Privacy

- Zero outbound HTTP telemetry or external API calls — see [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).
- Contribution guidelines: [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Licensed under the [MIT License](LICENSE).
