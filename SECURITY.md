# Security policy

## Reporting a vulnerability

Please report security issues **privately**: open a GitHub Security Advisory
("Report a vulnerability") or contact the maintainer directly. Do not open a
public issue for anything that could expose credentials or allow remote code
execution.

Include:

- affected version or commit
- the transport you used (stdio or HTTP)
- a minimal reproduction (redact API keys and prompt contents)

## Threat model

MAGI sends source code and instructions to third-party LLM providers. Two
classes of risk follow from that:

### 1. Data leaving the machine

| Control | Behaviour |
|---|---|
| Endpoint allow-list | `baseUrl` must be HTTPS and on a known host list; unknown hosts are refused unless explicitly allowed. |
| Redirects | `redirect: "error"` — an HTTP 30x can never downgrade to plaintext. |
| Loopback exception | Plain `http://` is accepted only for `localhost`/`127.0.0.1`/`::1`. |
| Send-scope confirmation | In the VS Code extension, selected text is attached only after an explicit confirmation that names the destination hosts. |
| Error bodies | Provider/proxy error text is masked (known key value, `Bearer`, `sk-…`, long tokens) before display. |
| Headers | OpenCode-specific headers are sent only to `opencode.ai`. |

### 2. The HTTP transport being reached by something else

| Control | Behaviour |
|---|---|
| Default bind | `127.0.0.1` only. |
| Non-loopback bind | Refused unless `MAGI_MCP_TOKEN` is set. |
| Bearer check | Constant-time comparison, length-checked first. |
| DNS rebinding | Requests whose `Host` header is not a loopback name are rejected (403). |
| Browser origin | Requests carrying an `Origin` header are rejected (403). MCP clients do not send it. |
| Body size | Capped at 2 MB; oversized requests get 413 before parsing. |
| Concurrency | At most 4 in-flight requests; further requests get 503 + `Retry-After`. |
| Shutdown | New requests are refused and in-flight work is drained. |

### Config writes (one-shot only)

- The resident HTTP MCP server is **never** started with `--allow-config-write`.
  Config writes through it stay fail-closed.
- `scripts/config-write.mjs` starts a **temporary** server on `127.0.0.1` with a
  free ephemeral port and `--allow-config-write`, performs
  `magi_config set` → `reload` → `show`, and stops the server in `finally`.
  No write-enabled listener is left behind.
- The script accepts only non-secret, non-endpoint keys (`MAGI_PROFILE`,
  `<UNIT>_MODEL`, `<UNIT>_MAX_TOKENS`, `<UNIT>_JSON_MODE`). API key values and
  profile-specific `BASE_URL`/`API_KEY` pairs remain outside this path (VS Code
  SecretStorage import, or `.env.local` as the last resort).
- `.env.local` is written atomically and untouched lines keep their original
  bytes/encoding (CP932 comments survive).

### 3. Model output as data

Model replies are untrusted input. JSON extraction is fail-closed: the first
complete top-level object is used, repairs are flagged, and a repaired reply
can never produce an `ok` verdict. Unknown severities are treated as `high`
rather than downgraded.

## Out of scope

- The security of the upstream LLM providers.
- Prompt-injection resistance of the models themselves; the tool mitigates it
  by requiring explicit human confirmation for destructive actions but cannot
  make a model immune.
- Secrets committed by users outside this repository.

## Supported versions

The project is pre-1.0. Security fixes land on `main`; there are no
maintained release branches yet.
