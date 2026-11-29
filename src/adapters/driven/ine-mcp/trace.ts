/**
 * Builds the map nodes of one INE MCP session from the real results of its tools. The server
 * enforces a fixed flow (operation, tables, groups, values, data) and each step only names things
 * the previous ones returned, so the recorder remembers the labels of every step and emits a node
 * when the agent actually uses the thing: the model's arguments choose which returned items become
 * nodes, but ids, labels and codes are INE's. Items INE never returned never become nodes.
 */

import type { Observation, TraceNode } from "../../../domain/dictamen.js";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

const norm = (t: string): string =>
  t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();

interface OperationInfo {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

interface ValueInfo {
  readonly id: string;
  readonly label: string;
  readonly name: string;
}

/** Keeps the map readable: series drawn per data step, and observations drawn per series. */
export const MAX_SERIES_PER_STEP = 12;
export const MAX_OBSERVATIONS_PER_SERIES = 16;

/**
 * First appearance wins: a series seen again (later call, other variables) keeps the parents it
 * was first drawn with.
 */
export class TraceRecorder {
  /** Operations seen in step 1, by INE numeric id and by code. */
  private readonly operations = new Map<string, OperationInfo>();
  /** Tables seen in step 2: name and the node id of the operation they were listed under. */
  private readonly tables = new Map<string, { name: string; op?: string }>();
  /** `${tableId}:${groupId}` to the variable's name, from step 3. */
  private readonly groups = new Map<string, string>();
  /** `${tableId}|${FK_Variable}:${valueId}` to the value, from step 4. */
  private readonly values = new Map<string, ValueInfo>();
  private readonly emitted = new Set<string>();

  /** Nodes this result adds; empty for steps that draw nothing and for refused calls. */
  record(
    tool: string,
    args: Readonly<Record<string, unknown>>,
    json: unknown,
    observations: readonly Observation[],
  ): TraceNode[] {
    if (!isObj(json)) return [];
    const out: TraceNode[] = [];
    const add = (node: TraceNode): void => {
      if (this.emitted.has(node.id)) return;
      this.emitted.add(node.id);
      out.push(node);
    };
    switch (tool) {
      case "ine_select_operation":
        this.learnOperations(json);
        break;
      case "ine_select_multiple_tables":
        this.tablesStep(json, add);
        break;
      case "ine_select_multiple_table_groups":
        this.groupsStep(args, json, add);
        break;
      case "ine_select_multiple_values":
        this.valuesStep(args, json, add);
        break;
      case "ine_select_multiple_table_data":
        this.dataStep(args, json, observations, add);
        break;
    }
    return out;
  }

  private learnOperations(json: Json): void {
    for (const o of arr(json.operations)) {
      if (!isObj(o) || !str(o.Codigo) || !str(o.Nombre)) continue;
      const info = { id: str(o.Id), code: str(o.Codigo), name: str(o.Nombre).trim() };
      if (info.id) this.operations.set(info.id, info);
      this.operations.set(info.code.toLowerCase(), info);
    }
  }

  /**
   * Nodes a call is about to use that earlier results already named, so the map draws them before the
   * (often slow) result arrives: the operations step 1 returned that the agent now lists tables for.
   * The same node is not emitted again when the result comes.
   */
  announce(tool: string, args: Readonly<Record<string, unknown>>): TraceNode[] {
    if (tool !== "ine_select_multiple_tables") return [];
    const out: TraceNode[] = [];
    for (const o of arr(paramsOf(args).operations)) {
      const op = isObj(o) ? this.operations.get(str(o.operation_id).trim().toLowerCase()) : undefined;
      if (op) this.emit(this.operationNode(op), (n) => out.push(n));
    }
    return out;
  }

  private emit(node: TraceNode, push: (n: TraceNode) => void): void {
    if (this.emitted.has(node.id)) return;
    this.emitted.add(node.id);
    push(node);
  }

  private operationNode(op: OperationInfo): TraceNode {
    return { id: `op:${op.code}`, kind: "operation", label: op.name, code: op.code, parents: [] };
  }

  /** Step 2: the operations whose tables were listed become stations; so do none of the tables yet. */
  private tablesStep(json: Json, add: (n: TraceNode) => void): void {
    for (const entry of arr(json.results_by_operation)) {
      if (!isObj(entry)) continue;
      const op = this.operations.get(str(entry.operation_id).toLowerCase());
      if (op) add(this.operationNode(op));
      for (const t of arr(entry.tables)) {
        if (!isObj(t) || !str(t.Id) || !str(t.Nombre)) continue;
        this.tables.set(str(t.Id), { name: str(t.Nombre).trim(), ...(op ? { op: `op:${op.code}` } : {}) });
      }
    }
  }

  /**
   * A table becomes a station once its groups or data are requested and INE named it, hanging from
   * the operation it was listed under. A table INE never listed under a known operation (the agent
   * opened it directly, or the tables step was refused) waits for its data: the data result names the
   * operation (`source`), so no line starts at a bare table. `sourceOp` is that operation in the data
   * step (null when the data result names none, the table is then drawn without one) and undefined in
   * the earlier steps.
   */
  private table(
    id: string,
    add: (n: TraceNode) => void,
    fallbackName?: string,
    sourceOp?: TraceNode | null,
  ): string | undefined {
    const known = this.tables.get(id);
    const name = known?.name ?? fallbackName;
    if (!id || !name) return undefined;
    const op = known?.op ?? sourceOp?.id;
    if (!op && sourceOp === undefined && !this.emitted.has(`table:${id}`)) return undefined;
    if (!known?.op && sourceOp) add(sourceOp);
    add({
      id: `table:${id}`,
      kind: "table",
      label: name,
      code: id,
      parents: op ? [op] : [],
    });
    return `table:${id}`;
  }

  /** The operation a data result names for its table: by step 1's code when known, else by INE id. */
  private sourceOperation(source: Json): TraceNode | undefined {
    const op = isObj(source.operation) ? source.operation : {};
    const id = str(op.id).trim();
    const known = this.operations.get(id.toLowerCase());
    if (known) return this.operationNode(known);
    const name = str(op.name).trim();
    return id && name ? { id: `op:${id}`, kind: "operation", label: name, code: id, parents: [] } : undefined;
  }

  private groupsStep(args: Readonly<Record<string, unknown>>, json: Json, add: (n: TraceNode) => void): void {
    for (const t of arr(json.results_by_table)) {
      if (!isObj(t)) continue;
      const tableId = str(t.table_id);
      for (const v of arr(t.selected_variables))
        if (isObj(v) && str(v.Id) && str(v.Nombre)) this.groups.set(`${tableId}:${str(v.Id)}`, str(v.Nombre));
    }
    for (const r of arr(paramsOf(args).requests)) if (isObj(r)) this.table(str(r.table_id), add);
  }

  private valuesStep(args: Readonly<Record<string, unknown>>, json: Json, add: (n: TraceNode) => void): void {
    for (const r of arr(json.results)) {
      if (!isObj(r)) continue;
      const tableId = str(r.table_id);
      const variable = this.groups.get(`${tableId}:${str(r.group_id)}`);
      for (const v of arr(r.selected_values)) {
        if (!isObj(v) || !str(v.Id) || !str(v.FK_Variable) || !str(v.Nombre)) continue;
        const name = str(v.Nombre).trim();
        this.values.set(`${tableId}|${str(v.FK_Variable)}:${str(v.Id)}`, {
          id: str(v.Id),
          name,
          label: variable ? `${variable}: ${name}` : name,
        });
      }
    }
    for (const r of arr(paramsOf(args).requests)) if (isObj(r)) this.table(str(r.table_id), add);
  }

  /** Step 5: the `tv` values the agent used, then the series and observations INE returned. */
  private dataStep(
    args: Readonly<Record<string, unknown>>,
    json: Json,
    observations: readonly Observation[],
    add: (n: TraceNode) => void,
  ): void {
    const tableNames = new Map<string, string>();
    const tableOps = new Map<string, TraceNode>();
    for (const block of arr(json.results)) {
      const source = isObj(block) && isObj(block.source) ? block.source : {};
      const table = isObj(source.table) ? source.table : {};
      if (str(table.id) && str(table.name)) tableNames.set(str(table.id), str(table.name).trim());
      const op = this.sourceOperation(source);
      if (str(table.id) && op) tableOps.set(str(table.id), op);
    }
    // tv values chosen per table, in the order the model listed them.
    const chosen = new Map<string, string[]>();
    for (const r of arr(paramsOf(args).requests)) {
      if (!isObj(r)) continue;
      const tableId = str(r.table_id);
      const tv = arr(r.tv).filter((x): x is string => typeof x === "string");
      chosen.set(tableId, [...(chosen.get(tableId) ?? []), ...tv]);
    }

    const variables = new Map<string, { id: string; name: string }[]>();
    for (const [tableId, tvs] of chosen) {
      const tableNode = this.table(tableId, add, tableNames.get(tableId), tableOps.get(tableId) ?? null);
      const list: { id: string; name: string }[] = [];
      for (const tv of tvs) {
        const value = this.values.get(`${tableId}|${tv.trim()}`);
        if (!value || !tableNode) continue;
        const id = `var:${tableId}:${value.id}`;
        add({ id, kind: "variable", label: value.label, parents: [tableNode] });
        list.push({ id, name: value.name });
      }
      variables.set(tableId, list);
    }

    // Only the map is capped: the case file keeps every observation.
    const perSeries = new Map<string, number>();
    for (const o of observations) {
      if (!perSeries.has(o.seriesCode) && perSeries.size >= MAX_SERIES_PER_STEP) continue;
      const count = perSeries.get(o.seriesCode) ?? 0;
      if (count >= MAX_OBSERVATIONS_PER_SERIES) continue;
      perSeries.set(o.seriesCode, count + 1);
      const tableNode = o.tableId
        ? this.table(o.tableId, add, tableNames.get(o.tableId), tableOps.get(o.tableId) ?? null)
        : undefined;
      const seriesId = `series:${o.seriesCode}`;
      if (count === 0) {
        // Exact match against a segment of the name: "Total" must not link to "Total Nacional".
        const segments = new Set(o.seriesName.split(/\.\s+/).map((x) => norm(x.replace(/\.$/, ""))));
        const vars = (variables.get(o.tableId ?? "") ?? [])
          .filter((v) => segments.has(norm(v.name)))
          .map((v) => v.id);
        add({
          id: seriesId,
          kind: "series",
          label: o.seriesName,
          code: o.seriesCode,
          parents: [...(tableNode ? [tableNode] : []), ...vars],
        });
      }
      add({
        id: `obs:${o.seriesCode}@${o.period}`,
        kind: "observation",
        label: o.period,
        code: o.period,
        parents: [seriesId],
        value: o.value,
        unit: o.unit,
        scale: o.scale,
        period: o.period,
      });
    }
  }
}

function paramsOf(args: Readonly<Record<string, unknown>>): Json {
  return isObj(args.params) ? args.params : {};
}
