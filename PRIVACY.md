# Privacy Policy — Maskra

Maskra is engineered as a **100% local, offline-first** privacy redaction runtime and ecosystem toolkit.

## Core Privacy Commitments

1. **Zero Outbound Network Egress**:
   - The MIT core library, CLI (`maskra`), local HTTP sidecar daemon (`maskra serve`), and `@maskra/mcp-server` do **not** transmit user documents, OCR outputs, detected PII, telemetry, usage analytics, or crash dumps to any remote server.
   - `maskra serve` binds strictly to loopback (`127.0.0.1`) by default and refuses non-loopback binds without explicit `--allow-remote` and `--token` authentication.
2. **Zero-Python Self-Contained Runtime**:
   - All cascade PII detection, CJK/proportional bounding-box interpolation, and irreversible `sharp`/libvips pixel masking run locally inside your process boundary.
3. **Zero Disk Persistence for Semantic Vault & Audit Logs**:
   - `SemanticVaultManager` keeps session AES-256-GCM encryption keys and placeholder mappings exclusively in volatile process memory with automatic TTL expiration and explicit `destroy()` buffer zeroing.
   - Cryptographic audit records (`*.maskra_audit.json`) store only SHA-256 digests, entity types, coordinates, and counts — never plaintext PII values.
4. **Desktop Application Boundary**:
   - Commercial desktop editions enforce OS-level egress restrictions (`connect-src 'none'` WebView CSP and sandbox entitlements with zero outbound client network permissions).
