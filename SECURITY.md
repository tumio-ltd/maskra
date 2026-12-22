# Security Policy

## Supported Versions

Only the latest release lines of `maskra`, `n8n-nodes-maskra`, and `@maskra/mcp-server` on the MIT public branch receive security updates.

## Security Architecture Highlights

- **Loopback-Only Sidecar Default**: `maskra serve` defaults to `127.0.0.1:8787` and rejects remote host binding unless both `--allow-remote` and an authentication `--token` (`MASKRA_SIDECAR_TOKEN`) are provided.
- **Zero-Plaintext Audit Trail**: SHA-256 compliance logs and scrubbed error outputs (`scrubError`) prevent leaked sensitive entities from appearing in logs or exception messages.
- **In-Memory Semantic Vault**: AES-256-GCM per-session ephemeral keys reside strictly in volatile memory and are wiped on TTL expiry or `DELETE /v1/vault/session/:id`.

## Reporting a Vulnerability

Please **do not** disclose security vulnerabilities, potential PII bypass edge cases, or redaction leaks via public GitHub issues.

- Report privately through GitHub Security Advisories (`Security -> Advisories -> Report a vulnerability`) on `https://github.com/tumio-ltd/maskra`, or email `security@tumio.site`.
- Include minimal synthetic reproduction payloads (**never attach real customer documents or live PII**).
- Initial acknowledgment target: within 48 hours.
