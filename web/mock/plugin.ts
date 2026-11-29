/**
 * Vite plugin that serves the Jovellanos HTTP API from fixtures. It only exists on the dev server
 * (`apply: "serve"`) and is only loaded when VITE_MOCK=1, so the production build cannot contain it.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import type { Dictamen, ProgressEvent, Turn } from "../src/types";
import { FIXTURES, pick, script } from "./fixtures.ts";

interface Run {
  id: string;
  claim: string;
  startedAt: number;
  /** Events with the absolute offset (ms from start) at which each one is due. */
  timeline: { due: number; event: ProgressEvent }[];
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
  });

export function mockApi(): Plugin {
  const runs = new Map<string, Run>();
  const published: Dictamen[] = [];
  const turns = new Map<string, Turn[]>();
  const turnEvents = new Map<string, Turn>();
  /** Thread id -> the dictamen it continues. */
  const threads = new Map<string, string>();
  let seq = 0;

  const finished = (run: Run) => {
    const last = run.timeline.at(-1);
    return last !== undefined && Date.now() - run.startedAt >= last.due;
  };

  const publish = (run: Run) => {
    const last = run.timeline.at(-1);
    if (last?.event.type === "final" && !published.some((d) => d.id === run.id))
      published.unshift(last.event.dictamen);
  };

  return {
    name: "jovellanos-mock-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname;
        if (!path.startsWith("/api/")) return next();

        if (path === "/api/health") return json(res, 200, { status: "ok" });

        if (path === "/api/dictamenes" && req.method === "POST") {
          let claim = "";
          try {
            claim = String((JSON.parse(await readBody(req)) as { claim?: unknown }).claim ?? "").trim();
          } catch {
            /* handled below */
          }
          if (claim.length < 5 || claim.length > 500)
            return json(res, 400, { error: "claim must be 5 to 500 characters" });
          const id = `mock-${Date.now().toString(36)}-${seq}`;
          const timeline: Run["timeline"] = [];
          let due = 0;
          for (const { delay, event } of script(id, claim, pick(claim, seq++))) {
            due += delay;
            timeline.push({ due, event });
          }
          runs.set(id, { id, claim, startedAt: Date.now(), timeline });
          return json(res, 202, { id });
        }

        if (path === "/api/dictamenes" && req.method === "GET") {
          for (const run of runs.values()) if (finished(run)) publish(run);
          const limit = Number(url.searchParams.get("limit") ?? 20);
          return json(res, 200, [...published, ...FIXTURES].slice(0, limit));
        }

        const events = /^\/api\/dictamenes\/([^/]+)\/events$/.exec(path);
        if (events) {
          const run = runs.get(decodeURIComponent(events[1] as string));
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          if (!run) {
            res.end(
              `data: ${JSON.stringify({ type: "error", id: events[1], message: "unknown dictamen", at: new Date().toISOString() })}\n\n`,
            );
            return;
          }
          const timers: NodeJS.Timeout[] = [];
          const elapsed = Date.now() - run.startedAt;
          for (const { due, event } of run.timeline) {
            const send = () => {
              res.write(`data: ${JSON.stringify(event)}\n\n`);
              if (event.type === "final" || event.type === "error") res.end();
            };
            if (due <= elapsed) send();
            else timers.push(setTimeout(send, due - elapsed));
          }
          req.on("close", () => {
            for (const t of timers) clearTimeout(t);
          });
          return;
        }

        const one = /^\/api\/dictamenes\/([^/]+)$/.exec(path);
        if (one && req.method === "GET") {
          const id = decodeURIComponent(one[1] as string);
          const fixture = FIXTURES.find((d) => d.id === id) ?? published.find((d) => d.id === id);
          if (fixture) return json(res, 200, fixture);
          const run = runs.get(id);
          if (!run) return json(res, 404, { error: "not found" });
          if (!finished(run)) return json(res, 202, { status: "running" });
          publish(run);
          return json(
            res,
            200,
            published.find((d) => d.id === id),
          );
        }

        // Conversations: a thread continues a dictamen; a follow-up naming a region becomes a new
        // (scripted) verification, anything else a discuss reply over the first citation.
        const root = (id: string) =>
          FIXTURES.find((d) => d.id === id) ??
          published.find((d) => d.id === id) ??
          (() => {
            const run = runs.get(id);
            if (run && finished(run)) publish(run);
            return published.find((d) => d.id === id);
          })();
        if (path === "/api/threads" && req.method === "POST") {
          let dictamenId = "";
          try {
            dictamenId = String(
              (JSON.parse(await readBody(req)) as { dictamenId?: unknown }).dictamenId ?? "",
            );
          } catch {
            /* handled below */
          }
          if (!root(dictamenId)) return json(res, 404, { error: "No existe esa verificación." });
          const id = `thread${Date.now().toString(36)}${seq++}`;
          threads.set(id, dictamenId);
          return json(res, 201, { id });
        }
        const thread = /^\/api\/threads\/([^/]+)$/.exec(path);
        if (thread && req.method === "GET") {
          const id = decodeURIComponent(thread[1] as string);
          const d = root(threads.get(id) ?? "");
          if (!d) return json(res, 404, { error: "No existe esa conversación." });
          const list = (turns.get(id) ?? []).map((t) => {
            if (!t.dictamenId) return t;
            const done = root(t.dictamenId);
            return done
              ? { ...t, dictamen: done, dictamenState: "done" }
              : { ...t, dictamenState: "running" };
          });
          return json(res, 200, { id, dictamenId: d.id, root: d, turns: list, pending: null });
        }
        const message = /^\/api\/threads\/([^/]+)\/messages$/.exec(path);
        if (message && req.method === "POST") {
          const id = decodeURIComponent(message[1] as string);
          const d = root(threads.get(id) ?? "");
          if (!d) return json(res, 404, { error: "No existe esa conversación." });
          let text = "";
          try {
            text = String((JSON.parse(await readBody(req)) as { text?: unknown }).text ?? "").trim();
          } catch {
            /* handled below */
          }
          if (text.length < 3 || text.length > 500)
            return json(res, 400, { error: "text must be 3 to 500 characters" });
          const list = turns.get(id) ?? [];
          const c = d.citations[0];
          if (/andaluc|madrid|catalu|galicia/i.test(text)) {
            const claim = `${d.claim} (en la región que preguntas)`;
            const dictamenId = `mock-${Date.now().toString(36)}-${seq}`;
            const timeline: Run["timeline"] = [];
            let due = 0;
            for (const { delay, event } of script(dictamenId, claim, pick(claim, seq++))) {
              due += delay;
              timeline.push({ due, event });
            }
            runs.set(dictamenId, { id: dictamenId, claim, startedAt: Date.now(), timeline });
            const verify: Turn = {
              id: `turn-${Date.now().toString(36)}-${seq++}`,
              threadId: id,
              seq: list.length + 1,
              question: text,
              intent: "verify",
              createdAt: new Date().toISOString(),
              claim,
              dictamenId,
              model: "mock",
              durationMs: 800,
            };
            turns.set(id, [...list, verify]);
            turnEvents.set(verify.id, verify);
            return json(res, 202, { turnId: verify.id });
          }
          const turn: Turn = {
            id: `turn-${Date.now().toString(36)}-${seq++}`,
            threadId: id,
            seq: list.length + 1,
            question: text,
            intent: "discuss",
            createdAt: new Date().toISOString(),
            reply: c
              ? `Lo comprobado aquí es ${String(c.observation.value).replace(".", ",")} en ${c.observation.period} [c1].\n\nEso no basta para responder a todo: faltan otros indicadores, y el INE no mide directamente si se vive mejor.`
              : "En esta conversación no hay cifras comprobadas en las que apoyarme.",
            ...(c
              ? {
                  sources: [
                    {
                      ref: "c1",
                      dictamenId: id,
                      localRef: c.ref,
                      claim: d.claim,
                      observation: c.observation,
                      apiUrl: c.apiUrl,
                      ineUrl: c.ineUrl,
                    },
                  ],
                }
              : {}),
            model: "mock",
            durationMs: 1200,
          };
          turns.set(id, [...list, turn]);
          turnEvents.set(turn.id, turn);
          return json(res, 202, { turnId: turn.id });
        }
        const turnStream = /^\/api\/threads\/([^/]+)\/turns\/([^/]+)\/events$/.exec(path);
        if (turnStream) {
          const turn = turnEvents.get(decodeURIComponent(turnStream[2] as string));
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          const at = new Date().toISOString();
          if (!turn) {
            res.end(
              `data: ${JSON.stringify({ type: "error", id: turnStream[2], message: "No existe esa respuesta.", at })}\n\n`,
            );
            return;
          }
          const steps = [
            { type: "started", id: turn.id, threadId: turn.threadId, question: turn.question, at },
            turn.intent === "verify"
              ? { type: "classified", id: turn.id, intent: "verify", claim: turn.claim, at }
              : { type: "classified", id: turn.id, intent: "discuss", at },
            ...(turn.intent === "verify"
              ? []
              : [
                  {
                    type: "checking",
                    id: turn.id,
                    ok: true,
                    summary: "Todas las cifras están comprobadas ✓",
                    at,
                  },
                ]),
            { type: "final", id: turn.id, turn },
          ];
          const timers = steps.map((event, i) =>
            setTimeout(() => {
              res.write(`data: ${JSON.stringify(event)}\n\n`);
              if (event.type === "final") res.end();
            }, i * 600),
          );
          req.on("close", () => {
            for (const t of timers) clearTimeout(t);
          });
          return;
        }

        json(res, 404, { error: "not found" });
      });
    },
  };
}
