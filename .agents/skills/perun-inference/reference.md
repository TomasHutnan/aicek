# PERUN Reference (condensed from the organizers' guide, Nov 2026)

## Endpoints
| What | URL |
| :--- | :--- |
| API base | `https://api.telit-hackathon2026.com/v1` |
| Browser chat | https://chat.telit-hackathon2026.com (same login as portal, no key needed, counts against budget) |
| Live model list (no auth, with context/capabilities) | `GET https://start.telit-hackathon2026.com/api/models` |
| Model list (auth) | `GET {base}/models` |
| Service status | https://start.telit-hackathon2026.com/status/ |
| GPU live stats | https://start.telit-hackathon2026.com/stats |
| Downloads | `https://start.telit-hackathon2026.com/files/{opencode.json, vscode-models.json, quickstart.py, quickstart.mjs, env.example, perungate-vscode-chat.vsix}` |

Env var names: the official guide uses `PERUN_BASE_URL` / `PERUN_API_KEY`; **this project uses `LLM_BASE_URL` / `LLM_API_KEY`** (see `.env.example`). Stick to the project names.

## Models (live list can change mid-event)
| id | Notes | Context | Max out | Speed (idle / busy) | Coeff |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `deepseek-v4.1-flash` | default; reasoning, tools | 262k | 32k | ~231 tok/s | 1.0× |
| `glm-5.3-flash` | reasoning, tools, **only vision model** | 262k | 32k | ~96 tok/s | 1.0× |
| `gpt-oss-120b` | fastest, good Slovak, no reasoning flag | 131k | 32k | ~358 / ~137 tok/s | 0.5× |
| `bge-m3` | embeddings, 1024-dim | 8k | – | – | 0.1× |
| `qwen3-embedding-4b` | embeddings, 2560-dim, ~10× slower, query prefix needed | 8k | – | – | 0.25× |

All chat backends run on vLLM 0.33 (`system_fingerprint` like `vllm-0.33.0-tp4-…`).

## Determinism / `seed` (tested 2026-11-28)
Test setup: the same prompt sent 4× with `temperature` and `seed` set, once sequentially and once 4-way parallel. Thinking was disabled where supported.

| Model | `seed` + any temp | Verdict |
| :--- | :--- | :--- |
| `gpt-oss-120b` | 4/4 identical (T=0 and T=1, parallel too) | **Deterministic.** Use it when reproducibility matters. |
| `glm-5.3-flash` | Sequential T=0: 4/4 identical. T=1 or parallel: ~1 in 4 diverges | Mostly. Batching with other traffic breaks it. |
| `deepseek-v4.1-flash` | Every response different, even T=0 + seed, sequential, `top_k=1` | **Not deterministic.** `seed`/`temperature` look ignored or overridden by the gateway. |

Without `seed`, all models give a different response every time.

Practical rules:
- `seed` is accepted (no error) and honoured where the backend supports it. Always send `seed` together with `temperature=0`.
- Even on the "deterministic" models, shared GPU batching with other users can flip tokens. Don't promise bit-exact output.
- For real reproducibility (tests, demos, eval runs), **cache responses on disk** keyed by a hash of `(model, messages, params)`.

## Limits & budget
- Per personal key: 4 parallel requests, 60 req/min, 1M tokens/min. The `<team>/app` key has higher limits.
- Without a team: 1M tokens total. In a team: 100M × members, shared. Chat, IDE and API share one budget.
- usage = tokens × coeff. **Cached prompt prefix counts 10 %**, so keep system prompts static and keep one task in one conversation (the gateway pins it to the same GPU).
- No request content is stored, only token counts. Still, don't send personal or sensitive data.

## Deploying
- The key lives on the backend only. Browser → your backend → PERUN. In Next.js, call it only from Route Handlers or Server Actions.
- Use the `<team>/app` key in deployment and set it as an env var on the host.
- Leaked key: click **New key** in the portal. The old key dies immediately and usage carries over. Blocked keys: ask in #ai-help on Slack.
- Keys stop working after the hackathon. Keep the base URL, key and model configurable so you can switch provider.

## Library quirks
- Python `openai`: `OpenAI(base_url=..., api_key=..., max_retries=5, timeout=300)`.
- LangChain `OpenAIEmbeddings`: you must pass `check_embedding_ctx_length=False`.
- LlamaIndex: `OpenAILike(..., is_chat_model=True, is_function_calling_model=True, context_window=262144)`, `OpenAILikeEmbedding`.
- Vercel AI SDK: `createOpenAICompatible({name: "perun", baseURL, apiKey})`.
- Rust: `async-openai` with `OpenAIConfig::new().with_api_base(base).with_api_key(key)`.
- Other tools (Continue, Cline, Aider, Zed, …): pick "OpenAI compatible". OpenCode model IDs carry a `perun/` prefix, and the VS Code picker adds a `(PERUN)` suffix. Never use either in API calls.

## Troubleshooting
| Symptom | Fix |
| :--- | :--- |
| `401` | Copy the whole key, including `sk-`, with no quotes or spaces. |
| `400` invalid model | Use the exact lowercase id. |
| `404` | Base URL must end in `/v1`. |
| `429` | Send fewer requests at once. The SDK retries. |
| `budget_exceeded` | Create or join a team, or ask in #ai-help. |
| `403` blocked | Ask in #ai-help. |
| `400` max context length | Trim history or switch to a longer-context model. |
| `524` after ~100 s | Use `stream=True`. |
| `503` "waking up" | Not an error. Wait for `Retry-After`; the SDK retries. |
| Answer cut off | Send the request again; capacity gets moved around. |
| Other `5xx` | Check the status page and wait. |
