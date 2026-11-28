---
name: perun-inference
description: Implements and debugs server-side LLM and embedding inference against the Hackathon TelIT PERUN OpenAI-compatible API. Use when adding AI endpoints, structured outputs, tool calling, vision parsing, RAG embeddings, batch inference scripts, or handling PERUN rate limits, timeouts, and model routing.
---

# PERUN In-App Inference Skill

## 1. Environment & Client Contract

- **Server-side only:** Never expose `LLM_API_KEY` in browser bundles, mobile apps, or git. Use personal keys for local dev and the `team/app` key in deployed environment variables.
- **Single client factory:** Instantiate one shared OpenAI-compatible client per service using `LLM_BASE_URL` and `LLM_API_KEY`.
- **Mandatory client settings:**
  - `max_retries=5` (handles transient `429` and `503` wake-up responses automatically via `Retry-After`).
  - `timeout=300` (long reasoning/cold-start protection).
- **Model IDs:** Pass exact lowercase IDs (e.g., `deepseek-v4.1-flash`). Never include `perun/` prefixes or `(PERUN)` suffixes.
- **Config overrides:** Always read model IDs from env vars with these defaults so models can be hot-swapped without code changes:

| Env Var | Default Model | Context | Coeff | Use Case |
| :--- | :--- | :--- | :--- | :--- |
| `LLM_MODEL_DEFAULT` | `deepseek-v4.1-flash` | 262,144 | 1.0× | General text, reasoning, tool calling, `json_schema` |
| `LLM_MODEL_FAST` | `gpt-oss-120b` | 131,072 | 0.5× | Low-latency UX, classification, short answers, Slovak, bulk jobs |
| `LLM_MODEL_VISION` | `glm-5.3-flash` | 262,144 | 1.0× | Images, screenshots, diagrams (base64 or URL) |
| `LLM_MODEL_EMBED` | `bge-m3` | 8,192 | 0.1× | Semantic search / RAG (1,024-dim, fast, strong Slovak) |

- **Live model check:** Organizers may start/stop models mid-event. Verify live availability via `GET https://start.telit-hackathon2026.com/api/models` (no auth required).

## 2. Critical Constraints & Gotchas

1. **Vision support:** Only `glm-5.3-flash` supports image inputs. Do not send `image_url` blocks to `deepseek-v4.1-flash` regardless of example snippets.
2. **Thinking overhead:** Chat models reason before answering, burning latency and token budget. For deterministic extraction, routing, or fast UX, suppress thinking:
   - Pass `reasoning_effort="low"` or `extra_body={"chat_template_kwargs": {"enable_thinking": False}}` (verify which parameter takes effect on the target model).
3. **524 Gateway Timeout (~100s):** Any long non-streaming generation risks a 524 timeout. Default to `stream=True` for user-facing text generation.
4. **Structured outputs:** Use `response_format={"type": "json_schema", "json_schema": {...}}` instead of prompt-only JSON instructions or regex parsing.
5. **Prefix cache preservation:** The PERUN gateway pins conversations to the same GPU and discounts cached prefixes against the token budget.
   - Keep system prompts static and byte-identical across turns.
   - Never inject volatile data (timestamps, request IDs, random seeds) into the system prompt; place dynamic data in the latest user message.

6. **Determinism (`seed`):** Measured behaviour: `gpt-oss-120b` with `seed` + `temperature=0` is reproducible. `glm-5.3-flash` mostly is, but breaks under concurrent load. `deepseek-v4.1-flash` is never reproducible, even with `seed`, T=0 or `top_k=1`. When reproducibility matters, use `gpt-oss-120b` and also cache responses keyed by a request hash. Details are in `reference.md`.

See `reference.md` (same folder) for endpoints, the full model table, budget rules, deployment, library quirks and troubleshooting.

## 3. Rate Limits & Concurrency

- **Per-key limits (personal):** 4 parallel requests, 60 requests/min, 1,000,000 tokens/min. (`team/app` key has higher limits.)
- **Budget:** Shared team pool of `100,000,000 × members` weighted tokens (`usage = tokens × coeff`).
- **Batch / async jobs:** Always gate concurrent calls with a semaphore bound to `LLM_MAX_CONCURRENCY` (default `4`):
  - Python: `asyncio.Semaphore(int(os.getenv("LLM_MAX_CONCURRENCY", "4")))`
  - TypeScript: `p-limit(Number(process.env.LLM_MAX_CONCURRENCY ?? 4))`
- **Cold starts (`503`):** Sleeping models return `503` with a `Retry-After` header while waking. Let the SDK retry; do not treat `503` as a fatal startup error.

## 4. RAG & Embeddings Rules

- **Max input:** 8,192 tokens per text. Always batch inputs (16–64 texts per `/v1/embeddings` call).
- **Non-mixable indices:** `bge-m3` outputs 1,024-dim vectors; `qwen3-embedding-4b` (0.25× coeff, ~10× slower) outputs 2,560-dim vectors. Switching models requires full re-indexing.
- **Qwen3 query prefix:** If `LLM_MODEL_EMBED=qwen3-embedding-4b`, prepend `Instruct: Given a question, retrieve relevant passages\nQuery: ` to search queries only—never to indexed documents.
- **LangChain requirement:** When using `OpenAIEmbeddings`, always pass `check_embedding_ctx_length=False`.

## 5. Verification Checklist Before Committing AI Code

1. Client initialized via centralized config with `max_retries=5` and `timeout=300`.
2. Zero hardcoded API keys, zero client-side key exposure, `.env` in `.gitignore`.
3. Async fan-out bounded by `LLM_MAX_CONCURRENCY`.
4. `stream=True` enabled for long generations; `json_schema` used for structured extraction.
5. Vision requests routed exclusively to `LLM_MODEL_VISION`.
6. Thinking disabled/reduced on latency-critical or classification routes.
