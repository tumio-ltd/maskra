# Contributing to Maskra

Thank you for your interest in contributing to **Maskra**! Maskra is a high-performance, zero-Python native visual document redaction and PII masking engine built for Node.js, desktop, and edge environments.

---

## Code of Conduct

All contributors and participants are expected to adhere to our [Code of Conduct](CODE_OF_CONDUCT.md). Please read it before participating.

---

## Development Environment Requirements

- **Node.js**: `>= 24.0.0` (Active LTS)
- **pnpm**: `>= 9.0.0`
- **Operating System**: Linux (glibc >= 2.17 / Debian / Ubuntu), macOS (Apple Silicon & Intel), or Windows 10/11 x64.

### Getting Started

```bash
# Clone the repository
git clone https://github.com/tumio-ltd/maskra.git
cd maskra

# Install dependencies
pnpm install

# Run static checks
pnpm typecheck
pnpm lint

# Run automated tests
pnpm test
```

---

## Branching & Commit Guidelines

1. **Default Working Branch**: Daily development takes place on the `agy` branch.
2. **Feature & Fix Branches**:
   - For specific tasks, branch off `agy`: `feat/<feature-name>` or `fix/<fix-name>`.
   - Submit Pull Requests targeting the `agy` branch.
   - **Never push or merge directly to `main`**.
3. **Commit Messages**:
   - Follow [Conventional Commits](https://www.conventionalcommits.org/):
     - `feat: ...` for new features
     - `fix: ...` for bug fixes
     - `docs: ...` for documentation
     - `refactor: ...` for code refactoring
     - `test: ...` for test suite additions/updates
     - `chore: ...` for build or maintenance tasks

---

## Critical Privacy & Quality Gates

When contributing code, you must respect the following security and architecture rules:

1. **Zero-Plaintext Memory Rule [TC-406]**:
   - Never retain raw sensitive plaintext in long-lived state or audit records.
   - Audit records store SHA-256 cryptographic hashes and geometric coordinates only.
2. **Zero-PII Synthetic Data Rule [RSK-09]**:
   - **NEVER** commit real personal identity cards, phone numbers, or actual policies.
   - All test fixtures must be generated programmatically with synthetic fake data.
3. **Memory Backpressure Compliance [TC-402, TC-405]**:
   - Batch pipelines must adhere to the 512MB memory backpressure watermark and release native buffers with `sharp.cache(false)`.
4. **Clean Pass on Typecheck & Lint**:
   - Every commit must pass `pnpm typecheck` and `pnpm lint` with zero errors and zero warnings.

---

## License

By contributing to Maskra, you agree that your contributions will be licensed under its [Apache-2.0 License](LICENSE).
