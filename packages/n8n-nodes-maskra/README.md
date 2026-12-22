# n8n-nodes-maskra

Zero-dependency MIT community node for [Maskra](https://github.com/tumio-ltd/maskra) — offline document privacy redaction and reversible semantic PII vault for n8n workflows.

## Architecture (Verified Community Node Compliant)

- **Zero Runtime Dependencies**: Uses standard Node.js `fetch()` with zero bundled native or third-party dependencies (`dependencies: {}`).
- **Zero Filesystem / Env Access**: Communicates strictly over HTTP with your local or private Maskra Sidecar (`maskra serve`, default `http://127.0.0.1:8787`).
- **Two Redaction Workflows**:
  1. **Redact Image**: Irreversibly overwrite PII regions (`black_box`, `pixelate`, `blur`) on binary document images and attach zero-plaintext SHA-256 audit metadata.
  2. **Vault Redact & Restore Text**: Replace sensitive fields with session placeholders (e.g., `[PERSON_1]`, `[ID_CARD_1]`) before calling external LLM nodes (Claude / OpenAI / DeepSeek), then restore original entities locally from the AES-256-GCM memory vault.

## Quick Start

1. Start your local Maskra HTTP Sidecar daemon:
   ```bash
   maskra serve --port 8787
   ```
2. Install `n8n-nodes-maskra` in your self-hosted n8n instance and configure **Sidecar Base URL** (`http://127.0.0.1:8787` or `http://maskra:8787` in Docker Compose).

## License

MIT — see [LICENSE](./LICENSE).
