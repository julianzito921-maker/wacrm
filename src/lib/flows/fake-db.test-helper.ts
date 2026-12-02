type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

export type FakeTables = Record<string, Row[]>;

function readColumn(row: Row, column: string): unknown {
  const [base, jsonKey] = column.split("->>");
  if (jsonKey === undefined) return row[base];
  const json = row[base] as Row | null | undefined;
  return json?.[jsonKey] ?? null;
}

let idCounter = 0;

export function createFakeDb(tables: FakeTables, failingTables: ReadonlySet<string> = new Set()) {

  function from(table: string) {
    tables[table] ??= [];
    const filters: Filter[] = [];
    let op: "select" | "update" | "insert" | "delete" = "select";
    let patch: Row = {};
    let inserted: Row[] = [];
    let limit: number | null = null;
    let headCount = false;

    const execute = () => {
      if (failingTables.has(table)) {
        return { data: null, error: { message: `${table} unavailable` }, count: null };
      }
      const rows = tables[table];
      if (op === "insert") {
        return { data: inserted.map((r) => structuredClone(r)), error: null, count: null };
      }
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        for (const r of matched) Object.assign(r, structuredClone(patch));
        return { data: matched.map((r) => structuredClone(r)), error: null, count: null };
      }
      if (op === "delete") {
        tables[table] = rows.filter((r) => !matched.includes(r));
        return { data: null, error: null, count: null };
      }
      const limited = limit === null ? matched : matched.slice(0, limit);
      return {
        data: headCount ? null : limited.map((r) => structuredClone(r)),
        error: null,
        count: matched.length,
      };
    };

    const builder: Record<string, unknown> = {
      select: (_cols?: string, opts?: { head?: boolean }) => {
        if (opts?.head) headCount = true;
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push((r) => readColumn(r, column) === value);
        return builder;
      },
      neq: (column: string, value: unknown) => {
        filters.push((r) => readColumn(r, column) !== value);
        return builder;
      },
      // `or` mínimo de PostgREST: «col.is.null,col.eq.valor».
      or: (expr: string) => {
        const partes = expr.split(",").map((p) => {
          const [col, oper, ...resto] = p.split(".");
          const valor = resto.join(".");
          return (r: Row) =>
            oper === "is" && valor === "null"
              ? (readColumn(r, col) ?? null) === null
              : oper === "eq"
                ? String(readColumn(r, col)) === valor
                : false;
        });
        filters.push((r) => partes.some((f) => f(r)));
        return builder;
      },
      is: (column: string, value: unknown) => {
        filters.push((r) => (readColumn(r, column) ?? null) === value);
        return builder;
      },
      lte: (column: string, value: unknown) => {
        filters.push((r) => {
          const v = readColumn(r, column);
          return v !== null && v !== undefined && String(v) <= String(value);
        });
        return builder;
      },
      gte: (column: string, value: unknown) => {
        filters.push((r) => {
          const v = readColumn(r, column);
          return v !== null && v !== undefined && String(v) >= String(value);
        });
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((r) => values.includes(readColumn(r, column)));
        return builder;
      },
      filter: (column: string, operator: string, value: unknown) => {
        if (operator === "eq") filters.push((r) => readColumn(r, column) === value);
        return builder;
      },
      order: () => builder,
      limit: (n: number) => {
        limit = n;
        return builder;
      },
      update: (values: Row) => {
        op = "update";
        patch = values;
        return builder;
      },
      delete: () => {
        op = "delete";
        return builder;
      },
      insert: (values: Row | Row[]) => {
        op = "insert";
        const list = Array.isArray(values) ? values : [values];
        inserted = list.map((v) => {
          idCounter += 1;
          return { id: `gen-${idCounter}`, vars: {}, reprompt_count: 0, transition_seq: 0, ...v };
        });
        tables[table].push(...inserted);
        return builder;
      },
      // Upsert mínimo: reemplaza por las columnas de `onConflict` (o
      // inserta si no hay fila). Lo usa el bloque Esperar respuesta para
      // `contact_custom_values`.
      upsert: (values: Row | Row[], opts?: { onConflict?: string }) => {
        op = "insert";
        const conflicto = (opts?.onConflict ?? "")
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
        const list = Array.isArray(values) ? values : [values];
        inserted = list.map((v) => {
          const existente =
            conflicto.length > 0
              ? tables[table].find((r) => conflicto.every((c) => r[c] === v[c]))
              : undefined;
          if (existente) {
            Object.assign(existente, structuredClone(v));
            return existente;
          }
          idCounter += 1;
          const fila = { id: `gen-${idCounter}`, ...v };
          tables[table].push(fila);
          return fila;
        });
        return builder;
      },
      maybeSingle: async () => {
        const result = execute();
        const data = Array.isArray(result.data) ? (result.data[0] ?? null) : null;
        return { data, error: result.error };
      },
      single: async () => {
        const result = execute();
        const data = Array.isArray(result.data) ? (result.data[0] ?? null) : null;
        return { data, error: result.error };
      },
      then: (resolve: (r: ReturnType<typeof execute>) => unknown) =>
        Promise.resolve().then(() => resolve(execute())),
    };
    return builder;
  }

  return {
    from,
    rpc: async () => ({ error: null }),
  };
}
