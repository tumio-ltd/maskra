# n8n-nodes-maskra

Zero-dependency MIT community node for [Maskra](https://github.com/tumio-ltd/maskra) — offline document privacy redaction and reversible semantic PII vault for n8n workflows.

## Architecture (Verified Community Node Compliant)

- **Zero Runtime Dependencies**: Uses standard Node.js `fetch()` with zero bundled native or third-party dependencies (`dependencies: {}`).
- **Zero Filesystem / Env Access**: Communicates strictly over HTTP with your local or private Maskra Sidecar (`maskra serve`, default `http://127.0.0.1:8787`).
- **Two Redaction Workflows**:
  1. **Redact Image**: Irreversibly overwrite PII regions (`black_box`, `pixelate`, `blur`) on binary document images and attach zero-plaintext SHA-256 audit metadata.
  2. **Vault Redact & Restore Text**: Replace sensitive fields with session placeholders (e.g., `[PERSON_1]`, `[ID_CARD_1]`) before calling external LLM nodes (Claude / OpenAI / DeepSeek), then restore original entities locally from the AES-256-GCM memory vault.

## Quick Start

### Option A: Local CLI Sidecar (Same Host)

1. Start your local Maskra HTTP Sidecar daemon:
   ```bash
   npx -y maskra serve --port 8787
   ```
2. Install `n8n-nodes-maskra` in your self-hosted n8n instance and set **Sidecar Base URL** to `http://127.0.0.1:8787` (leave **Bearer Token** empty unless you started `maskra serve` with `--token` / `MASKRA_SIDECAR_TOKEN`).

### Option B: Zero-Egress Docker Compose (Recommended)

Attach both `n8n` and `ghcr.io/tumio-ltd/maskra-sidecar:latest` to an isolated `internal: true` Docker bridge network:

- Set `MASKRA_SIDECAR_TOKEN` on the `maskra-sidecar` container (required by `--allow-remote` inside the container).
- In the **Maskra Privacy Redaction** node parameters, set:
  - **Sidecar Base URL**: `http://maskra-sidecar:8787` (Docker Compose service hostname, **not** `127.0.0.1`)
  - **Bearer Token**: the exact value configured in `MASKRA_SIDECAR_TOKEN`

### Sidecar Environment Variables & Model Notes

| Sidecar Variable | Required | Default | Purpose |
| :--- | :---: | :--- | :--- |
| `MASKRA_SIDECAR_TOKEN` | **Yes** *(Docker / `--allow-remote`)* | *(none)* | Shared Bearer secret checked against the node's **Bearer Token** field. |
| `MASKRA_MODEL_DIR` | Optional *(required for `Redact Image`)* | `/app/models` | Mount directory containing offline OCR models (`ocr_det.onnx`, `ocr_rec.onnx`, `ppocr_keys_v1.txt`). **`Vault Redact Text` and `Vault Restore Text` work out of the box without OCR models.** |
| `NODE_ENV` | Optional | `production` | Already set inside the Docker image; usually no override needed. |

> **Why is there no separate third-party Credential type?** Maskra runs strictly as a self-hosted, zero-egress local HTTP sidecar with no cloud account or OAuth API. Connection URL and optional Bearer Token are configured directly in the node parameters so all traffic stays on localhost or your private Docker network.

## Included Workflow Templates

See [`workflows/`](./workflows) for 5 ready-to-import English templates (`01_redact_binary_image.json` through `05_id_policy_ocr_sidecar.json`).

## License

MIT — see [LICENSE](./LICENSE).
