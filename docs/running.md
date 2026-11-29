# Running Jovellanos on your machine

Jovellanos is meant to run on your own computer, for you: there is no public server. The
[README](../README.md#quick-start) has the copy-paste quick start; this page has the details.
Every variable is in the table in [architecture.md](architecture.md#configuration), and
`.env.example` is the commented template.

`pnpm preflight` checks what a real verification needs (Node, pnpm, uv, the model endpoint, the
INE API) and says what is missing. It reads `.env`, never prints the key and runs before
`pnpm install`.

## Choosing a model

The model drafts the verdict; the notary checks every figure against INE whatever the model. Any
OpenAI-compatible Chat Completions endpoint with tool calls works.

| Option | Set in `.env` | Cost and quality |
| --- | --- | --- |
| DeepSeek (default, recommended) | `MODEL_API_KEY` (get one at [platform.deepseek.com](https://platform.deepseek.com)) | About 0.01 USD per verification with `deepseek-flash`; the model the prompts were tuned and evaluated on (see [evaluation.md](evaluation.md)). |
| Another provider | `MODEL_BASE_URL` (https), `MODEL_NAME`, `MODEL_API_KEY`, and its prices in `MODEL_USD_PER_M_*` | Untested. Without prices the daily USD cap cannot work and the server says so at startup. |
| A model on this machine | `MODEL_BASE_URL`, `MODEL_NAME`; no key | Free and private (the claim never leaves your machine; INE is still queried). Needs a GPU, and small models are much weaker; see [Local models](#local-models). |

The daily caps protect your credit: `MAX_USD_PER_DAY` (default 5 USD of estimated spend),
`MAX_RUNS_PER_DAY` (200) and `MAX_TOKENS_PER_RUN` (1 000 000 per verification). The estimate uses
DeepSeek's prices on DeepSeek's endpoint and `0` elsewhere unless you set `MODEL_USD_PER_M_*`.
Most verifications use 100 000 to 200 000 tokens, but a long exploration can pass 500 000; the cap
leaves room for those. Most input tokens of a run are served from DeepSeek's prompt cache (84 % in
the held-out evaluation), so even a run that reaches the cap costs about 0.08 USD.

### What leaves your machine

- The claim you type, the INE results the agent reads and its draft go to the model endpoint you
  configured (DeepSeek's servers, outside the EU, by default). With a local model they stay on
  your machine.
- The INE APIs are queried (by the INE MCP server and by the notary).
- Nothing else: no telemetry, no analytics, no other service. Fonts are self-hosted.

Claims and dictámenes are stored in the SQLite file `DATABASE_PATH` (created readable by you
only); delete it to forget them. The browser keeps a history only if you agree in the notice.

## With Docker

Needs Docker with Compose 2.24 or newer. Nothing else: the image has Node, the web app and the
INE MCP server built in.

```sh
cp .env.example .env          # add MODEL_API_KEY, or point MODEL_BASE_URL at a local model
docker compose up --build     # http://localhost:8787; Ctrl-C stops it
```

For the offline demo (scripted model and fixture data, no key, no network) put
`JOVELLANOS_OFFLINE=1` in `.env`. Other commands:

```sh
docker compose up -d --build  # in the background
docker compose logs -f
docker compose down           # keeps the data volume; add -v to delete it
```

`compose.yaml` loads `.env` (optional), then fixes `HOST`, `PORT`, `DATABASE_PATH` and
`INE_MCP_COMMAND` to the container's values, so the same `.env` works for `pnpm start`. It
publishes the port on `127.0.0.1` only (`JOVELLANOS_PORT` changes the host side), maps
`host.docker.internal` to your machine, and runs the container with a read-only root filesystem
(`/tmp` is a 64 MB tmpfs), `no-new-privileges`, all capabilities dropped, and limits of 1 GB of
memory, 1.5 CPUs and 256 processes. It does not restart by itself.

A key in `.env` becomes an environment variable of the container, visible to anyone who can run
`docker inspect` on your machine. To keep it out, put it in a file, mount it and set
`MODEL_API_KEY_FILE` to the path inside the container.

### What is in the image

- `node:26-bookworm-slim` (matches `.nvmrc`) and the `uv` image, both pinned by tag and
  `@sha256` digest. Everything else the build downloads is checked against a pinned digest by
  `docker/fetch-verified.mjs`: pnpm (`PNPM_VERSION`, which must equal `packageManager` in
  `package.json`, and `PNPM_INTEGRITY`, the registry's sha512) and the static `tini` binary
  (`TINI_VERSION`, `TINI_SHA256_AMD64`, `TINI_SHA256_ARM64`).
- `dist/` (server) and `web/dist/` (reader interface), production dependencies only.
- The INE MCP server, installed at **build time** into `/opt/uv` with a pinned managed Python
  (3.12): the source archive of the commit of tag `v1.0.0` (`INE_MCP_REF`, checked against
  `INE_MCP_SHA256`), its runtime dependencies from the upstream `uv.lock` exported **with hashes**
  and installed with `--require-hashes`, and its wheel built without build isolation from
  `docker/ine-mcp/build-requirements.txt` (hatchling, also hashed). Nothing is downloaded when the
  container starts or when a verification spawns the server.
- Runs as the unprivileged `node` user with `tini` as PID 1 (SIGTERM reaches node, MCP children
  are reaped), `HOST=0.0.0.0` (needed inside a container; Compose publishes on loopback),
  `PORT=8787`, `DATABASE_PATH=/data/jovellanos.db`, a volume at `/data` and a `HEALTHCHECK` on
  `/api/health`.

### The INE MCP sandbox

Each verification spawns the INE MCP server (Python) as a child of the Node process, with the
same user in the same container. Its environment holds no key, but without more it could read
the key file or the parent's memory and `/proc/<parent>/environ`. The image therefore starts it
through `docker/ine-mcp/sandbox.py`, which applies a
[Landlock](https://docs.kernel.org/userspace-api/landlock.html) sandbox first:

- files: read and execute only under `/opt/uv`, `/usr` and `/lib`, read `/etc`, read and write
  `/tmp` and `/dev`, read its own `/proc/self`. `/data`, `/app` and every other process's `/proc`
  entry are denied;
- processes: a sandboxed process cannot ptrace, and so cannot read the memory or environment of,
  any process outside the sandbox;
- network (Landlock ABI 4 and newer, Linux 6.7+): outgoing TCP only to port 443.

Landlock needs Linux 5.13 or newer with `landlock` in the active LSMs, as on current Debian,
Ubuntu and Fedora. The first log line of the container says whether the kernel has it. Where it
does not (Docker Desktop's virtual machine on macOS and Windows may not; not verified), the
default `INE_MCP_SANDBOX=auto` runs the server without the sandbox: on your own machine it only
shares the container with your own key. `INE_MCP_SANDBOX=required` in `.env` refuses instead, and
verifications then fail with an error. To check a running container:
`docker compose exec jovellanos /opt/uv/bin/ine-mcp-sandbox --check` (every line must say
`denied`).

## With Node

Needs Node 24 or newer (`.nvmrc` pins 26, which CI also tests with 24), pnpm and
[uv](https://docs.astral.sh/uv/) (it starts the INE MCP server).

```sh
cp .env.example .env          # add MODEL_API_KEY, or point MODEL_BASE_URL at a local model
pnpm install
pnpm build
pnpm start                    # http://localhost:8787
```

`JOVELLANOS_OFFLINE=1 pnpm start` runs the offline demo with no `.env` at all. `pnpm dev` runs the
server with reload plus the web dev server on <http://localhost:5173>.

The server listens on `127.0.0.1` only: the app has no login, so anyone who can reach it can spend
your credit. `HOST=0.0.0.0` exposes it to your network, and the server warns. Requests addressed
to any other host name are refused (421), which stops a web page from reaching the server through
DNS rebinding; list names you really use in `ALLOWED_HOSTS`.

The INE MCP server runs through `uvx`, pinned to the commit of tag `v1.0.0`. Unlike the image,
this path does **not** sandbox it and its Python dependencies are resolved by uv when it is first
installed, without hashes: it runs as your user and could read your files, `.env` included, if
the package or one of its dependencies were compromised. If that matters to you, use Docker, or
keep the key out of the folder with `MODEL_API_KEY_FILE`.

## Local models

Any server with an OpenAI-compatible `/v1/chat/completions` and tool calls works. The model must
handle long tool results and a context of 32 000 tokens or more; small models are much weaker at
the investigation and at citing exactly. The notary still checks every figure, so a weak model
gives more `unverifiable` verdicts, not invented numbers.

| Server | `MODEL_BASE_URL` (Node) | From Docker |
| --- | --- | --- |
| [Ollama](https://ollama.com) | `http://localhost:11434/v1` | `http://host.docker.internal:11434/v1` |
| [LM Studio](https://lmstudio.ai) | `http://localhost:1234/v1` | `http://host.docker.internal:1234/v1` |
| llama.cpp `llama-server --jinja` | `http://localhost:8080/v1` | `http://host.docker.internal:8080/v1` |

Set `MODEL_NAME` to the model id the server lists (`ollama list`, LM Studio's model list).
Notes:

- Ollama gives a model a small context by default, which silently cuts long tool results. Start
  the server with `OLLAMA_CONTEXT_LENGTH=32768`, or make a variant with
  `PARAMETER num_ctx 32768` in a Modelfile (`ollama create`).
- A model running on a CPU, or a GPU too small for it, can take minutes per turn: raise
  `MODEL_TIMEOUT_SECONDS` (default 60, at most 300 per request) and `RUN_TIMEOUT_SECONDS`
  (default 300 per verification). Each model turn must still answer within 5 minutes, and the
  turns that read a long INE result are the slowest.
- On Linux, a server listening on `127.0.0.1` is not reachable from containers; make it listen
  on the Docker bridge too (for Ollama, `OLLAMA_HOST`), or use the Node path. Docker Desktop
  forwards `host.docker.internal` to the host's loopback.
- Only Ollama was tried. LM Studio and llama.cpp follow the same API, but their JSON
  mode and tool calling depend on the model's chat template.

### What a local model did here

Measured on 2026-11-28 with Ollama 0.40, a 16-thread laptop CPU and the claim "La tasa de paro en
España es superior al 10%." (DeepSeek: `justified`, 28 s). The 8 GB GPU was busy with other work,
so both models ran on the CPU only, with `num_ctx 32768`; no GPU run was measured.

| Model | Speed (prompt, output) | Result |
| --- | --- | --- |
| `qwen3:4b-instruct-2507-q4_K_M` | about 9 and 4 tokens/s | Well-formed tool calls for four steps; the turn that read a long INE result took over 5 minutes and the run failed after 26 minutes, with no verdict. |
| `qwen3:0.6b` | about 62 and 12 tokens/s | One tool step, then a JSON draft (so JSON mode works) with an invalid verdict field; the run failed after 2 minutes, with no verdict. |

The first request alone is about 6 000 tokens (instructions and tool definitions), so a model
needs a few hundred tokens per second of prompt processing, which in practice means a GPU, to
finish a verification within the limits. Neither run reached the notary, so nothing wrong was
published. On a CPU, use DeepSeek or another provider.

## Data, health and logs

- The SQLite database is `DATABASE_PATH` (Node) or the `jovellanos-data` volume at `/data`
  (Docker). Back it up by copying `jovellanos.db*` while the server is stopped.
- `GET /api/health` returns `{"status":"ok"}`; Docker uses it for the healthcheck.
- Logs go to stdout and stderr. SIGTERM (Ctrl-C, `docker compose down`) ends open runs, closes
  the database and exits, forcing exit after 10 s; Compose waits 15 s.
- A configuration error (for example no key for DeepSeek) stops the server at startup with a
  one-line message.

## If your key leaks

Revoke it in your provider's console and create a new one, update `.env` (or the key file) and
restart. Check the provider's usage page for spend you do not recognise.

## Upgrading the INE MCP pin

The pin is the `INE_MCP_REF` build argument in the `Dockerfile` and the commit in
`INE_MCP_COMMAND`: a **commit SHA**, not a tag. To move to a new release of
[es-ine/mcp](https://github.com/es-ine/mcp):

1. Resolve the tag to its commit: `gh api repos/es-ine/mcp/git/ref/tags/<tag> --jq .object.sha`
   (if the type is `tag`, dereference it with `git/tags/<sha>`).
2. Update the defaults of `INE_MCP_REF` and `INE_MCP_SHA256` in the `Dockerfile` (the second is
   `curl -fsSL https://github.com/es-ine/mcp/archive/<sha>.tar.gz | sha256sum`). The build
   installs the dependencies, with their hashes, from that commit's `uv.lock`; it fails if the
   lock file is missing. If the new release needs another build backend than hatchling,
   regenerate `docker/ine-mcp/build-requirements.txt` (the command is in the file).
3. Update the commit everywhere else: `DEFAULT_INE_MCP_COMMAND` in
   `src/composition/config.ts`, `.env.example`, the configuration table in
   `docs/architecture.md`, `NOTICE`, `src/adapters/driven/ine-mcp/` (toolbox and its test) and
   `test/live/ine-live.test.ts`.
4. Rebuild and run the checks.

`UV_VERSION`, `PYTHON_VERSION` and the base image digests are bumped the same way (Dependabot
keeps the digests and the GitHub Actions fresh). A new `PNPM_VERSION` (keep it equal to
`packageManager`) needs its `PNPM_INTEGRITY` from `npm view pnpm@<version> dist.integrity`; a
new `TINI_VERSION` needs both checksums from the `.sha256sum` files of its GitHub release.
