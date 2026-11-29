import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type {
  ResearchToolbox,
  ResearchToolboxFactory,
  ToolOutcome,
  ToolSpec,
} from "../../../application/ports/index.js";
import type { TraceNode } from "../../../domain/dictamen.js";
import { mapToolResult, type TableNames, type TablePeriods } from "./outcome.js";
import { TraceRecorder } from "./trace.js";

/** The part of an MCP client the toolbox needs; tests inject a fake. */
export interface McpSession {
  listTools(): Promise<readonly ToolSpec[]>;
  callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<{ text: string; isError: boolean }>;
  close(): Promise<void>;
}

export interface IneMcpOptions {
  /** Full command line, e.g. "uvx --from git+https://github.com/es-ine/mcp@814f02bc307bb71631ceb96404156ddbdcb76e4e ine-mcp". */
  readonly command: string;
  /** Per tool call, ms. The first call after start can be slow (uvx may build the package). */
  readonly callTimeoutMs?: number;
}

/** Splits a command line on whitespace. Quoting is not supported: the default needs none. */
export function splitCommand(line: string): { command: string; args: string[] } {
  const [command = "", ...args] = line.trim().split(/\s+/);
  if (command === "") throw new Error("INE_MCP_COMMAND is empty");
  return { command, args };
}

export class IneMcpToolbox implements ResearchToolbox {
  private readonly tableNames: TableNames = new Map();
  private readonly tablePeriods: TablePeriods = new Map();
  /** Map nodes of this session (one session is one dictamen), each reported once. */
  private readonly trace = new TraceRecorder();

  constructor(
    private readonly session: McpSession,
    private readonly callTimeoutMs = 60_000,
  ) {}

  listTools(): Promise<readonly ToolSpec[]> {
    return this.session.listTools();
  }

  /** Never throws for a failing tool: the model gets an error result and can react. */
  async call(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<ToolOutcome> {
    const timeout = AbortSignal.timeout(this.callTimeoutMs);
    try {
      const { text, isError } = await this.session.callTool(
        name,
        args,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      const outcome = mapToolResult(name, args, text, isError, this.tableNames, this.tablePeriods);
      if (outcome.isError) return outcome;
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return outcome;
      }
      const nodes = this.trace.record(name, args, json, outcome.observations);
      return nodes.length > 0 ? { ...outcome, nodes } : outcome;
    } catch (e) {
      signal?.throwIfAborted();
      const why = timeout.aborted ? "tiempo de espera agotado" : e instanceof Error ? e.message : String(e);
      return {
        content: `The INE tool failed: ${why}`,
        observations: [],
        summary: `La consulta «${name}» al INE ha fallado: ${why}`,
        isError: true,
      };
    }
  }

  announce(name: string, args: Readonly<Record<string, unknown>>): readonly TraceNode[] {
    return this.trace.announce(name, args);
  }

  close(): Promise<void> {
    return this.session.close().catch(() => {});
  }
}

/** One MCP session (one server process) per verification: the server enforces step order per session. */
export class IneMcpToolboxFactory implements ResearchToolboxFactory {
  constructor(
    private readonly options: IneMcpOptions,
    private readonly connect: () => Promise<McpSession> = () => connectIneMcp(options.command),
  ) {}

  async open(): Promise<ResearchToolbox> {
    let session: McpSession;
    try {
      session = await this.connect();
    } catch (e) {
      throw new Error(`Could not start the INE MCP server: ${e instanceof Error ? e.message : String(e)}`);
    }
    return new IneMcpToolbox(session, this.options.callTimeoutMs);
  }
}

export async function connectIneMcp(commandLine: string): Promise<McpSession> {
  const { command, args } = splitCommand(commandLine);
  // The transport's default environment passes only a safe subset (PATH, HOME, ...), so the key is
  // not in the child's own environment. That alone does not hide it: the child runs as the same
  // user and could read /proc/<parent>/environ or the key file. The production image therefore
  // starts the server under a Landlock sandbox (docker/ine-mcp/sandbox.py); see docs/running.md.
  const transport = new StdioClientTransport({ command, args, stderr: "ignore" });
  const client = new Client({ name: "jovellanos", version: "0.1.0" });
  await client.connect(transport);
  return {
    async listTools() {
      const { tools } = await client.listTools();
      return tools.map((t) => ({
        name: t.name,
        description: t.description ?? "",
        parameters: t.inputSchema as Record<string, unknown>,
      }));
    },
    async callTool(name, args, signal) {
      const res = await client.callTool(
        { name, arguments: { ...args } },
        undefined,
        signal ? { signal } : undefined,
      );
      const content = Array.isArray(res.content) ? res.content : [];
      const text = content
        .map((c) => (c && typeof c === "object" && "text" in c ? String(c.text) : ""))
        .join("");
      return { text, isError: res.isError === true };
    },
    close: () => client.close(),
  };
}
