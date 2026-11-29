# 2. Any OpenAI-compatible model through plain `fetch`

**Decision.** The `ReasoningModel` adapter talks to an OpenAI-compatible Chat Completions endpoint
with `fetch`. No vendor SDK. DeepSeek is the default; the endpoint, key and model are
configuration (`MODEL_*`), so another provider or a local server (Ollama, LM Studio, llama.cpp)
can stand in.

**Why.** The adapter needs one request shape (chat plus tools, JSON mode, optional
`reasoning_effort`) and exact control over what is sent back (including provider reasoning text)
and over error handling. `fetch` is in the platform and adds no dependency to audit; the same
request shape is what local servers implement, so users who want no provider at all can run one.

**Consequences.** Provider quirks live in `src/adapters/driven/openai-compatible/` only; the core
sees `ChatMessage` and `ModelTurn`. Prompts are tuned and evaluated on DeepSeek; other models are
supported, not tuned for.
