import type {
  ChatMessage,
  ModelTurn,
  ReasoningModel,
  ToolCall,
  ToolSpec,
} from "../../../application/ports/index.js";

export type ModelRequest = Parameters<ReasoningModel["complete"]>[0];

/** A scripted turn: a literal answer, or a function of the request (to block, assert, throw). */
export type ScriptedTurn =
  | Partial<ModelTurn>
  | ((request: ModelRequest) => Promise<Partial<ModelTurn>> | Partial<ModelTurn>);

/** Replays a fixed script of turns, one per `complete` call, and records every request. */
export class ScriptedReasoningModel implements ReasoningModel {
  readonly requests: { messages: readonly ChatMessage[]; tools?: readonly ToolSpec[]; json?: boolean }[] = [];
  private next = 0;

  constructor(
    private readonly script: readonly ScriptedTurn[],
    readonly name = "scripted-model",
  ) {}

  async complete(request: ModelRequest): Promise<ModelTurn> {
    // Snapshot: the caller keeps mutating its messages array after the call.
    this.requests.push({
      messages: [...request.messages],
      ...(request.tools ? { tools: request.tools } : {}),
      ...(request.json !== undefined ? { json: request.json } : {}),
    });
    const entry = this.script[this.next++];
    if (entry === undefined) throw new Error(`Scripted model ran out of turns at call ${this.next}`);
    const turn = typeof entry === "function" ? await entry(request) : entry;
    return {
      content: turn.content ?? "",
      toolCalls: turn.toolCalls ?? [],
      ...(turn.reasoning ? { reasoning: turn.reasoning } : {}),
      ...(turn.usage ? { usage: turn.usage } : {}),
    };
  }
}

export function toolCall(id: string, name: string, args: unknown): ToolCall {
  return { id, name, arguments: JSON.stringify(args) };
}
