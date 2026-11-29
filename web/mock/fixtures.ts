/**
 * Dev-only fixtures for the mock API (VITE_MOCK=1). Never imported by src/, never in the build.
 * Only EPA452434 (and its two periods) is a verified INE series; the other series codes and values
 * are illustrative stand-ins that exercise the interface.
 */
import type {
  Citation,
  Dictamen,
  NotaryObjection,
  ProgressEvent,
  SeriesPoint,
  TraceNode,
  TrailStep,
} from "../src/types";

/** Series histories below are illustrative (plausible shape, not INE data), except the cited points. */
const quarterly = (rows: [string, number][]): SeriesPoint[] =>
  rows.map(([period, value]) => {
    const year = Number(period.slice(0, 4));
    const q = Number(period.slice(5));
    return { period, date: `${year}-${String((q - 1) * 3 + 1).padStart(2, "0")}-01`, value };
  });
const EPA_SERIES = quarterly([
  ["2023T4", 11.76],
  ["2024T1", 12.29],
  ["2024T2", 11.27],
  ["2024T3", 11.21],
  ["2024T4", 10.61],
  ["2025T1", 11.36],
  ["2025T2", 10.29],
  ["2025T3", 10.45],
  ["2025T4", 9.93],
  ["2026T1", 10.52],
  ["2026T2", 9.87],
  ["2026T3", 10.18],
]);
const annual = (rows: [number, number][]): SeriesPoint[] =>
  rows.map(([year, value]) => ({ period: String(year), date: `${year}-01-01`, value }));
const BIRTHS_SERIES = annual([
  [2015, 420290],
  [2016, 410583],
  [2017, 393181],
  [2018, 369302],
  [2019, 360617],
  [2020, 341315],
  [2021, 337380],
  [2022, 329251],
  [2023, 322075],
  [2024, 318005],
]);
const monthly = (rows: number[]): SeriesPoint[] =>
  rows.map((value, i) => {
    const m = ((i + 10) % 12) + 1;
    const year = 2025 + Math.floor((i + 10) / 12);
    return {
      period: `${year}M${String(m).padStart(2, "0")}`,
      date: `${year}-${String(m).padStart(2, "0")}-01`,
      value,
    };
  });
const IPC_GENERAL = monthly([2.8, 2.9, 3.0, 2.8, 2.7, 2.3, 2.2, 2.4, 2.6, 2.9, 3.0, 3.1]);
const IPC_FOOD = monthly([4.7, 4.9, 5.1, 4.8, 4.5, 4.6, 4.4, 4.7, 5.0, 5.1, 5.0, 5.2]);

const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
/** `n` days before today at hh:mm, so the history groups into "Hoy", "Ayer" and older dates. */
const daysAgo = (n: number, hh: number, mm: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
};

const epa = (period: string, date: string, value: number, note: string): Citation => ({
  ref: period === "2026T3" ? "c1" : "c2",
  observation: {
    seriesCode: "EPA452434",
    seriesName: "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.",
    period,
    date,
    value,
    unit: "Tasas",
    scale: "Unidades",
    tableId: "65334",
  },
  apiUrl: `https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/EPA452434?date=${date.replaceAll("-", "")}`,
  ineUrl: "https://www.ine.es/jaxiT3/Tabla.htm?t=65334",
  note: note,
  series: EPA_SERIES,
});

type Step = [string, TrailStep["kind"], string] | [string, TrailStep["kind"], string, TraceNode[]];

/** The INE MCP tool (or the calculator) a fixture step stands for, from its wording. */
const toolOf = (summary: string): string =>
  /^Calculo/.test(summary)
    ? "calcular"
    : /^Busco/.test(summary)
      ? "ine_select_operation"
      : /^Filtro|^Elijo|valores/.test(summary)
        ? "ine_select_multiple_values"
        : /^Pido|^Compruebo|observaci|\d,\d|\d\.\d{3}/.test(summary)
          ? "ine_select_multiple_table_data"
          : "ine_select_multiple_table_groups";

/** Fixture steps, with the tool names the real adapter reports (a result carries its call's tool). */
const trail = (steps: Step[]): TrailStep[] => {
  let last: string | undefined;
  return steps.map(([at, kind, summary, nodes]) => {
    if (kind === "tool_call") last = toolOf(summary);
    const tool = kind === "note" ? undefined : kind === "tool_call" ? last : (last ?? toolOf(summary));
    if (kind === "tool_result") last = undefined;
    return { at, kind, summary, ...(tool ? { tool } : {}), ...(nodes ? { nodes } : {}) };
  });
};

// Map nodes (see the trace contract). Operation, table and series ids are INE's where cited in the
// mock dictámenes; every other id, label and value below is illustrative.
const op = (code: string, label: string): TraceNode => ({
  id: `op:${code}`,
  kind: "operation",
  label,
  code,
  parents: [],
});
const tbl = (id: string, label: string, opCode: string): TraceNode => ({
  id: `table:${id}`,
  kind: "table",
  label,
  code: id,
  parents: [`op:${opCode}`],
});
const val = (tableId: string, valueId: string, label: string): TraceNode => ({
  id: `var:${tableId}:${valueId}`,
  kind: "variable",
  label,
  parents: [`table:${tableId}`],
});
const ser = (code: string, label: string, tableId: string, valueIds: string[]): TraceNode => ({
  id: `series:${code}`,
  kind: "series",
  label,
  code,
  parents: [`table:${tableId}`, ...valueIds.map((v) => `var:${tableId}:${v}`)],
});
const obs = (code: string, period: string, value: number, unit: string, scale = "Unidades"): TraceNode => ({
  id: `obs:${code}@${period}`,
  kind: "observation",
  label: period,
  code: period,
  parents: [`series:${code}`],
  value,
  unit,
  scale,
  period,
});
const calc = (n: number, label: string, parents: string[], value: number): TraceNode => ({
  id: `calc:${n}`,
  kind: "calculation",
  label,
  parents,
  value,
});

const EPA = "Encuesta de Población Activa (EPA)";
const EPA_TABLE = "Tasas de paro por distintos grupos de edad, sexo y comunidad autónoma";
const EPA_NAME = "Tasa de paro de la población. Ambos sexos. Total Nacional. Total.";

const t0 = (s: number) => new Date(Date.UTC(2026, 10, 27, 9, 14, s)).toISOString();

const paro: Dictamen = {
  id: "paro-2026",
  claim: "El paro ha bajado del 10 % este año",
  verdict: "unjustified",
  headline:
    "La tasa de paro no ha bajado del 10 %: está en el 10,18 % y ha subido desde el trimestre anterior.",
  reasoning:
    "Según la Encuesta de Población Activa, la tasa de paro del tercer trimestre de 2026 es del 10,18 % [c1], por encima del umbral que cita la afirmación.\n\nAdemás, el dato no refleja una bajada reciente: en el segundo trimestre la tasa era del 9,87 % [c2], de modo que entre un trimestre y otro ha subido 0,31 puntos [k1], un aumento relativo del 3,14 % [k2].",
  citations: [
    epa(
      "2026T3",
      "2026-07-01",
      10.18,
      "Tasa de paro del último trimestre publicado, el que sirve de referencia para la afirmación.",
    ),
    epa("2026T2", "2026-04-01", 9.87, "Tasa de paro del trimestre anterior, para ver la tendencia reciente."),
  ],
  computations: [
    {
      ref: "k1",
      kind: "difference",
      inputs: ["c2", "c1"],
      result: 0.31,
      label: "Cambio de la tasa de paro entre 2026T2 y 2026T3",
    },
    {
      ref: "k2",
      kind: "percent_change",
      inputs: ["c2", "c1"],
      result: 3.14,
      label: "Variación relativa de la tasa de paro entre 2026T2 y 2026T3",
    },
  ],
  caveats: [
    "La EPA es una encuesta a hogares: sus tasas tienen un margen de error muestral y se revisan al publicar el trimestre siguiente.",
    "«Este año» se ha interpretado como el último dato publicado frente al trimestre anterior; con otra comparación el resultado podría variar.",
  ],
  trail: trail([
    [t0(0), "note", "Entiendo la afirmación: compara la tasa de paro con el 10 %."],
    [t0(2), "tool_call", "Busco la operación de la tasa de paro"],
    [t0(5), "tool_result", "Encuentro la Encuesta de Población Activa (EPA).", [op("EPA", EPA)]],
    [t0(7), "tool_call", "Abro la tabla 65334 de la EPA"],
    [
      t0(9),
      "tool_result",
      "Tasas de paro por grupos de edad, sexo y comunidad.",
      [tbl("65334", EPA_TABLE, "EPA")],
    ],
    [t0(11), "tool_call", "Filtro: ambos sexos, total nacional, todas las edades"],
    [
      t0(13),
      "tool_result",
      "Tres valores elegidos.",
      [
        val("65334", "454", "Sexo: Ambos sexos"),
        val("65334", "16473", "Total Nacional"),
        val("65334", "15668", "Edad: Total"),
      ],
    ],
    [t0(15), "tool_call", "Pido los últimos periodos de la serie EPA452434"],
    [
      t0(18),
      "tool_result",
      "Tasa de paro: 10,18 en el tercer trimestre y 9,87 en el segundo.",
      [
        ser("EPA452434", EPA_NAME, "65334", ["454", "16473", "15668"]),
        obs("EPA452434", "2025T4", 9.93, "Tasas"),
        obs("EPA452434", "2026T1", 10.52, "Tasas"),
        obs("EPA452434", "2026T2", 9.87, "Tasas"),
        obs("EPA452434", "2026T3", 10.18, "Tasas"),
      ],
    ],
    [t0(21), "tool_call", "Calculo la variación entre 2026T2 y 2026T3"],
    [
      t0(23),
      "tool_result",
      "Sube 0,31 puntos, un 3,14 %.",
      [
        calc(1, "Diferencia", ["obs:EPA452434@2026T2", "obs:EPA452434@2026T3"], 0.31),
        calc(2, "Variación porcentual", ["obs:EPA452434@2026T2", "obs:EPA452434@2026T3"], 3.14),
      ],
    ],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: iso(95),
  durationMs: 21_400,
};

const births = (value: number, ref: string, note: string): Citation => ({
  ref,
  observation: {
    seriesCode: "MNP27120",
    seriesName: "Nacimientos. Total. Total Nacional.",
    period: "2024",
    date: "2024-01-01",
    value,
    unit: "Personas",
    scale: "Unidades",
    tableId: "69427",
  },
  apiUrl: "https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/MNP27120?date=20240101",
  ineUrl: "https://www.ine.es/jaxiT3/Tabla.htm?t=69427",
  note,
  series: BIRTHS_SERIES,
});

const nacimientos: Dictamen = {
  id: "nacimientos-2024",
  claim: "En 2024 nacieron menos de 320.000 niños",
  verdict: "justified",
  headline: "En 2024 nacieron 318.005 niños, por debajo de los 320.000.",
  reasoning:
    "El Movimiento Natural de la Población recoge 318.005 nacimientos en España durante 2024 [c1]. La cifra queda 1.995 por debajo del umbral de 320.000 [k1], así que la afirmación se sostiene tal como está formulada.",
  citations: [births(318005, "c1", "Nacimientos totales en España en 2024, dato provisional del INE.")],
  computations: [
    {
      ref: "k1",
      kind: "difference",
      inputs: ["c1"],
      result: -1995,
      label: "Distancia entre los nacimientos de 2024 y el umbral de 320.000",
    },
  ],
  caveats: [
    "El dato de 2024 es provisional y el INE lo consolida al año siguiente; las variaciones suelen ser de pocos cientos.",
  ],
  trail: trail([
    [t0(0), "tool_call", "Busco la estadística de nacimientos"],
    [
      t0(2),
      "tool_result",
      "Encuentro el Movimiento Natural de la Población.",
      [op("MNP", "Movimiento Natural de la Población")],
    ],
    [t0(4), "tool_call", "Consulto la tabla 69427"],
    [
      t0(5),
      "tool_result",
      "Encuentro la serie de nacimientos totales.",
      [
        tbl("69427", "Nacimientos por sexo y edad de la madre", "MNP"),
        val("69427", "7", "Total nacimientos"),
        val("69427", "11", "Total Nacional"),
      ],
    ],
    [
      t0(7),
      "tool_result",
      "Nacimientos de 2023 y 2024.",
      [
        ser("MNP27120", "Nacimientos. Total. Total Nacional.", "69427", ["7", "11"]),
        obs("MNP27120", "2023", 322075, "Personas"),
        obs("MNP27120", "2024", 318005, "Personas"),
      ],
    ],
    [t0(9), "note", "Comparo el dato de 2024 con el umbral de la afirmación."],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: daysAgo(12, 13, 48),
  durationMs: 15_200,
};

const ipc: Dictamen = {
  id: "ipc-alimentos",
  claim: "Los precios han subido un 5 % en el último año",
  verdict: "misleading",
  headline: "Solo los alimentos han subido en torno al 5 %: el conjunto de los precios sube un 3,1 %.",
  reasoning:
    "La variación anual del IPC general en octubre de 2026 es del 3,1 % [c1], lejos del 5 % de la afirmación. La cifra se acerca a ese 5 % únicamente en el grupo de alimentos y bebidas no alcohólicas, que subió un 5,2 % [c2]. Por tanto, la dirección es correcta, pero el tamaño solo vale para un grupo concreto de precios.",
  citations: [
    {
      ref: "c1",
      observation: {
        seriesCode: "IPC278296",
        seriesName: "Índice general. Variación anual. Total Nacional.",
        period: "2026M10",
        date: "2026-10-01",
        value: 3.1,
        unit: "Tasas",
        scale: "Unidades",
        tableId: "50902",
      },
      apiUrl: "https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/IPC278296?date=20261001",
      ineUrl: "https://www.ine.es/jaxiT3/Tabla.htm?t=50902",
      note: "Variación anual del conjunto de precios al consumo.",
      series: IPC_GENERAL,
    },
    {
      ref: "c2",
      observation: {
        seriesCode: "IPC278298",
        seriesName: "Alimentos y bebidas no alcohólicas. Variación anual. Total Nacional.",
        period: "2026M10",
        date: "2026-10-01",
        value: 5.2,
        unit: "Tasas",
        scale: "Unidades",
        tableId: "50902",
      },
      apiUrl: "https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/IPC278298?date=20261001",
      ineUrl: "https://www.ine.es/jaxiT3/Tabla.htm?t=50902",
      note: "El único grupo cuya subida anual se aproxima al 5 %.",
      series: IPC_FOOD,
    },
  ],
  computations: [
    {
      ref: "k1",
      kind: "difference",
      inputs: ["c1", "c2"],
      result: 2.1,
      label: "Distancia entre la subida de alimentos y la del IPC general",
    },
  ],
  caveats: [
    "El IPC mide la variación del precio de una cesta fija; no equivale a lo que cada hogar nota en su gasto.",
  ],
  trail: trail([
    [t0(0), "tool_call", "Busco el Índice de Precios de Consumo"],
    [t0(3), "tool_result", "Encuentro el IPC.", [op("IPC", "Índice de Precios de Consumo (IPC)")]],
    [t0(5), "tool_call", "Consulto la tabla 50902"],
    [
      t0(8),
      "tool_result",
      "Encuentro la variación anual del índice general.",
      [
        tbl("50902", "Índices nacionales: general y de grupos ECOICOP", "IPC"),
        tbl("50913", "Índices por subclases", "IPC"),
        val("50902", "72", "Tipo de dato: Variación anual"),
        val("50902", "74", "Total Nacional"),
      ],
    ],
    [t0(10), "tool_call", "Compruebo los grupos de gasto del IPC"],
    [
      t0(12),
      "tool_result",
      "Índice general 3,1 y alimentos 5,2.",
      [
        ser("IPC278296", "Índice general. Variación anual. Total Nacional.", "50902", ["72", "74"]),
        ser("IPC278298", "Alimentos y bebidas no alcohólicas. Variación anual. Total Nacional.", "50902", [
          "72",
          "74",
        ]),
        obs("IPC278296", "2026M09", 2.9, "Tasas"),
        obs("IPC278296", "2026M10", 3.1, "Tasas"),
        obs("IPC278298", "2026M09", 5.1, "Tasas"),
        obs("IPC278298", "2026M10", 5.2, "Tasas"),
      ],
    ],
    [t0(14), "tool_call", "Calculo la distancia entre ambas cifras"],
    [
      t0(15),
      "tool_result",
      "Alimentos queda 2,1 puntos por encima.",
      [calc(1, "Diferencia", ["obs:IPC278296@2026M10", "obs:IPC278298@2026M10"], 2.1)],
    ],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: daysAgo(1, 11, 5),
  durationMs: 33_800,
};

const crimen: Dictamen = {
  id: "criminalidad-madrid",
  claim: "La criminalidad ha subido un 20 % en Madrid",
  verdict: "unverifiable",
  headline: "El INE no publica la criminalidad: no hay datos con los que comprobarlo.",
  reasoning:
    "El INE solo publica estadísticas de condenados, que recogen a las personas sentenciadas y no los delitos conocidos por la policía. Esos delitos, que son los que miden la criminalidad, los publica el Ministerio del Interior. Con los datos del INE no se puede confirmar ni desmentir una subida del 20 % en Madrid.",
  citations: [],
  computations: [],
  caveats: [
    "Para esta afirmación habría que consultar el Balance de Criminalidad del Ministerio del Interior.",
  ],
  trail: trail([
    [t0(0), "tool_call", "Busco estadísticas de criminalidad en el INE"],
    [
      t0(4),
      "tool_result",
      "Solo encuentro la estadística de condenados, que no mide delitos.",
      [op("ECP", "Estadística de Condenados: Adultos")],
    ],
    [t0(7), "note", "Me abstengo: el INE no publica lo que la afirmación necesita."],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: daysAgo(3, 17, 30),
  durationMs: 9_600,
};

const cite = (
  ref: string,
  code: string,
  name: string,
  period: string,
  date: string,
  value: number,
  unit: string,
  tableId: string,
  note: string,
): Citation => ({
  ref,
  observation: { seriesCode: code, seriesName: name, period, date, value, unit, scale: "Unidades", tableId },
  apiUrl: `https://servicios.ine.es/wstempus/js/ES/DATOS_SERIE/${code}?date=${date.replaceAll("-", "")}`,
  ineUrl: `https://www.ine.es/jaxiT3/Tabla.htm?t=${tableId}`,
  note,
});

// Two operations: births and deaths come from different INE operations, so the map has two lines.
// Series MNP162 = 321684 and MNP92517 = 444945 are the figures of the brief; table ids, the second
// operation code and the uncited 2024 values are illustrative.
const muertes: Dictamen = {
  id: "muertes-2025",
  claim: "En 2025 murieron más personas de las que nacieron",
  verdict: "justified",
  headline: "En 2025 murieron 444.945 personas y nacieron 321.684: hubo 123.261 muertes más que nacimientos.",
  reasoning:
    "En 2025 se registraron 321.684 nacimientos en España [c1]. En el mismo año fallecieron 444.945 personas [c2]. La diferencia entre defunciones y nacimientos es de 123.261 personas [k1], así que la afirmación se sostiene.",
  citations: [
    cite(
      "c1",
      "MNP162",
      "Nacimientos. Total. Total Nacional.",
      "2025",
      "2025-01-01",
      321684,
      "Personas",
      "69427",
      "Nacimientos totales de 2025.",
    ),
    cite(
      "c2",
      "MNP92517",
      "Defunciones. Total. Total Nacional.",
      "2025",
      "2025-01-01",
      444945,
      "Personas",
      "69434",
      "Defunciones totales de 2025.",
    ),
  ],
  computations: [
    {
      ref: "k1",
      kind: "difference",
      inputs: ["c1", "c2"],
      result: 123261,
      label: "Defunciones menos nacimientos en 2025",
    },
  ],
  caveats: ["Los datos de 2025 son provisionales y el INE los consolida al año siguiente."],
  trail: trail([
    [t0(0), "tool_call", "Busco nacimientos y defunciones"],
    [
      t0(3),
      "tool_result",
      "Encuentro el Movimiento Natural de la Población.",
      [op("MNP", "Movimiento Natural de la Población")],
    ],
    [t0(5), "tool_call", "Abro la tabla 69427"],
    [
      t0(7),
      "tool_result",
      "Nacimientos por sexo y edad de la madre.",
      [
        tbl("69427", "Nacimientos por sexo y edad de la madre", "MNP"),
        val("69427", "7", "Total nacimientos"),
      ],
    ],
    [
      t0(9),
      "tool_result",
      "Nacimientos de 2024 y 2025.",
      [
        ser("MNP162", "Nacimientos. Total. Total Nacional.", "69427", ["7"]),
        obs("MNP162", "2024", 318005, "Personas"),
        obs("MNP162", "2025", 321684, "Personas"),
      ],
    ],
    [t0(11), "tool_call", "Busco las defunciones"],
    [
      t0(14),
      "tool_result",
      "Encuentro los Indicadores Demográficos Básicos.",
      [op("IDB", "Indicadores Demográficos Básicos")],
    ],
    [t0(16), "tool_call", "Abro la tabla 69434"],
    [
      t0(18),
      "tool_result",
      "Defunciones por sexo y edad.",
      [tbl("69434", "Defunciones por sexo y edad", "IDB"), val("69434", "9", "Total defunciones")],
    ],
    [
      t0(20),
      "tool_result",
      "Defunciones de 2024 y 2025.",
      [
        ser("MNP92517", "Defunciones. Total. Total Nacional.", "69434", ["9"]),
        obs("MNP92517", "2024", 432000, "Personas"),
        obs("MNP92517", "2025", 444945, "Personas"),
      ],
    ],
    [t0(22), "tool_call", "Calculo la diferencia entre defunciones y nacimientos"],
    [
      t0(24),
      "tool_result",
      "123.261 más defunciones.",
      [calc(1, "Diferencia", ["obs:MNP162@2025", "obs:MNP92517@2025"], 123261)],
    ],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: daysAgo(1, 19, 42),
  durationMs: 28_100,
};

// Shape of a real run (PR #8): two series of one table sharing a value, joined by a calculation,
// plus a table that was opened and not used. Series codes are INE's; the rest is illustrative.
const mujeres: Dictamen = {
  id: "paro-mujeres",
  claim: "La tasa de paro de las mujeres es superior a la de los hombres",
  verdict: "justified",
  headline: "El paro femenino es del 11,28 % y el masculino del 9,2 %: 2,08 puntos más.",
  reasoning:
    "En el tercer trimestre de 2026 la tasa de paro de las mujeres es del 11,28 % [c1], mientras que la de los hombres es del 9,2 % [c2]. La distancia es de 2,08 puntos [k1], de modo que la afirmación es cierta.",
  citations: [
    cite(
      "c1",
      "EPA423501",
      "Tasa de paro de la población. Mujeres. Total Nacional.",
      "2026T3",
      "2026-07-01",
      11.28,
      "Tasas",
      "65219",
      "Tasa de paro de las mujeres.",
    ),
    cite(
      "c2",
      "EPA423488",
      "Tasa de paro de la población. Hombres. Total Nacional.",
      "2026T3",
      "2026-07-01",
      9.2,
      "Tasas",
      "65219",
      "Tasa de paro de los hombres.",
    ),
  ],
  computations: [
    {
      ref: "k1",
      kind: "difference",
      inputs: ["c1", "c2"],
      result: 2.08,
      label: "Distancia entre la tasa femenina y la masculina",
    },
  ],
  caveats: ["La EPA es una encuesta a hogares: sus tasas tienen margen de error muestral."],
  trail: trail([
    [t0(0), "tool_call", "Busco la tasa de paro por sexo"],
    [t0(3), "tool_result", "Encuentro la EPA.", [op("EPA", EPA)]],
    [t0(5), "tool_call", "Abro las tablas 65219 y 4247"],
    [
      t0(8),
      "tool_result",
      "Dos tablas de paro.",
      [
        tbl("65219", "Tasas de paro por sexo y grupo de edad", "EPA"),
        tbl("4247", "Parados por sexo y grupo de edad", "EPA"),
      ],
    ],
    [
      t0(10),
      "tool_result",
      "Elijo hombres, mujeres y total de edad.",
      [
        val("65219", "452", "Sexo: Hombres"),
        val("65219", "453", "Sexo: Mujeres"),
        val("65219", "10559", "Edad: Total"),
      ],
    ],
    [
      t0(13),
      "tool_result",
      "Hombres 9,2 y mujeres 11,28.",
      [
        ser("EPA423488", "Tasa de paro de la población. Hombres. Total Nacional.", "65219", ["452", "10559"]),
        ser("EPA423501", "Tasa de paro de la población. Mujeres. Total Nacional.", "65219", ["453", "10559"]),
        obs("EPA423488", "2026T2", 8.84, "Tasas"),
        obs("EPA423488", "2026T3", 9.2, "Tasas"),
        obs("EPA423501", "2026T2", 11.02, "Tasas"),
        obs("EPA423501", "2026T3", 11.28, "Tasas"),
      ],
    ],
    [t0(15), "tool_call", "Calculo la diferencia entre ambas tasas"],
    [
      t0(17),
      "tool_result",
      "2,08 puntos.",
      [calc(1, "Diferencia", ["obs:EPA423501@2026T3", "obs:EPA423488@2026T3"], 2.08)],
    ],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: iso(18),
  durationMs: 19_700,
};

// Twelve monthly observations of one series, summed by a calculation: the uncited ones collapse into
// one range station. Series code, table id and every value are illustrative.
const MONTHS = Array.from({ length: 12 }, (_, i) => `2025M${String(i + 1).padStart(2, "0")}`);
const MONTHLY = [27400, 25100, 26800, 25900, 27200, 26300, 28100, 27600, 27300, 26900, 25800, 26400];
const mensual: Dictamen = {
  id: "nacimientos-mensuales",
  claim: "En 2025 nacieron más de 320.000 niños",
  verdict: "justified",
  headline: "En 2025 nacieron 322.800 niños, más de los 320.000.",
  reasoning:
    "Los nacimientos de diciembre de 2025 fueron 26.400 [c1]. Sumando los doce meses de 2025 salen 322.800 nacimientos [k1], por encima del umbral de 320.000.",
  citations: [
    cite(
      "c1",
      "MNP9999",
      "Nacimientos. Total. Total Nacional. Mensual.",
      "2025M12",
      "2025-12-01",
      26400,
      "Personas",
      "69428",
      "Nacimientos de diciembre de 2025.",
    ),
  ],
  computations: [
    { ref: "k1", kind: "sum", inputs: ["c1"], result: 322800, label: "Suma de los nacimientos de 2025" },
  ],
  caveats: ["Los datos mensuales son provisionales."],
  trail: trail([
    [t0(0), "tool_call", "Busco los nacimientos mensuales"],
    [
      t0(3),
      "tool_result",
      "Encuentro el Movimiento Natural de la Población.",
      [op("MNP", "Movimiento Natural de la Población")],
    ],
    [t0(6), "tool_result", "Tabla de nacimientos mensuales.", [tbl("69428", "Nacimientos por mes", "MNP")]],
    [
      t0(9),
      "tool_result",
      "Doce meses de 2025.",
      [
        ser("MNP9999", "Nacimientos. Total. Total Nacional. Mensual.", "69428", []),
        ...MONTHS.map((m, i) => obs("MNP9999", m, MONTHLY[i] as number, "Personas")),
      ],
    ],
    [t0(12), "tool_call", "Calculo la suma de 2025"],
    [
      t0(14),
      "tool_result",
      "322.800 nacimientos.",
      [
        calc(
          1,
          "Suma",
          MONTHS.map((m) => `obs:MNP9999@${m}`),
          322800,
        ),
      ],
    ],
  ]),
  objections: [],
  model: "deepseek-flash",
  createdAt: daysAgo(5, 9, 12),
  durationMs: 24_000,
};

/** Objections of the downgraded fixture. */
const objection: NotaryObjection[] = [
  { code: "value_mismatch", ref: "c1", detail: "EPA452434 2026T3: cited 10.2, INE says 10.18" },
  { code: "ungrounded_number", detail: "12,4 appears in the text without a citation" },
];

/** A draft the notary could not confirm: downgraded to "no data", with its objections listed. */
const rebajado: Dictamen = {
  ...paro,
  id: "paro-rebajado",
  claim: "El paro está en el 10,2 % según la última EPA",
  verdict: "unverifiable",
  headline: "No ha sido posible comprobarlo: la comprobación de cifras no pudo confirmar el dato citado.",
  reasoning:
    "El borrador citaba una tasa de paro del 10,2 % [c1] que el INE publica como 10,18 %, así que no se puede dar por buena.",
  citations: [paro.citations[0] as Citation],
  computations: [],
  objections: objection,
  createdAt: daysAgo(8, 16, 20),
  durationMs: 41_300,
};

export const FIXTURES: Dictamen[] = [mujeres, paro, muertes, ipc, crimen, mensual, rebajado, nacimientos];

/** Which fixture answers a submitted claim. A claim containing "notario" shows the objections note. */
export function pick(claim: string, seq: number): Dictamen {
  const text = claim.toLowerCase();
  if (text.includes("fedatario") || text.includes("notario")) return rebajado;
  if (/crimin|delito|robo|segur/.test(text)) return crimen;
  if (/murieron|muert|defunc|fallec/.test(text)) return muertes;
  if (/mujer|hombre|sexo/.test(text)) return mujeres;
  if (/naci|natalid|ni[nñ]os/.test(text)) return nacimientos;
  if (/precio|ipc|inflaci|cesta/.test(text)) return ipc;
  if (/paro|desempleo/.test(text)) return paro;
  return FIXTURES[seq % FIXTURES.length] as Dictamen;
}

/**
 * The event sequence of a run, with the delay (ms) before each event and timestamps that match it.
 * The rhythm follows runs measured against the real server on 2026-11-28: a model turn of 1.5 to 3 s
 * before each tool call, INE answers in under a second except a slow table search (16 s measured),
 * then the draft. The draft here is followed by a 12 s silence on purpose, to show the waiting state
 * holding up when nothing arrives.
 */
export function script(
  id: string,
  claim: string,
  source: Dictamen,
): { delay: number; event: ProgressEvent }[] {
  let clock = Date.now();
  const stamp = (delay: number) => {
    clock += delay;
    return new Date(clock).toISOString();
  };
  const out: { delay: number; event: ProgressEvent }[] = [];
  const push = (delay: number, make: (at: string) => ProgressEvent) =>
    out.push({ delay, event: make(stamp(delay)) });
  const step = (delay: number, s: Omit<TrailStep, "at">) =>
    push(delay, (at) => ({ type: "trail", id, step: { ...s, at } }));

  push(150, (at) => ({ type: "started", id, claim, at }));
  const turns = [2600, 1800, 2200, 1500, 2900, 1700];
  let calls = 0;
  source.trail.forEach((s, i) => {
    if (s.kind === "tool_call") {
      calls++;
      step(turns[i % turns.length] as number, s);
    } else if (s.kind === "tool_result") {
      // The second INE call is the slow table search.
      step(calls === 2 ? 6500 : 700, s);
    } else step(1200, s);
  });
  step(1400, { kind: "note", summary: "Redacto el borrador del dictamen" });
  push(12_000, (at) => ({ type: "drafted", id, verdict: source.verdict, at }));
  step(60, { kind: "note", summary: "El notario comprueba cada cifra contra la API del INE" });
  for (const c of source.citations) {
    const failed = source.objections.some((o) => o.ref === c.ref);
    push(450, (at) => ({
      type: "notary",
      id,
      ref: c.ref,
      ok: !failed,
      summary: `${c.observation.seriesCode} · ${c.observation.period} = ${String(c.observation.value).replace(".", ",")} ${failed ? "\u2717" : "\u2713"}`,
      at,
    }));
  }
  push(700, (at) => ({ type: "final", id, dictamen: { ...source, id, claim, createdAt: at } }));
  return out;
}
