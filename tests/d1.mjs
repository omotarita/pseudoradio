// A stand-in for Cloudflare D1 built on Node's SQLite, so the real schema and queries are exercised in tests.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export function makeD1() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const stmt = (q) => ({
    q,
    args: [],
    bind(...a) {
      this.args = a;
      return this;
    },
    async first() {
      return sql.prepare(q).get(...this.args) ?? null;
    },
    async all() {
      return { results: sql.prepare(q).all(...this.args) };
    },
    async run() {
      const r = sql.prepare(q).run(...this.args);
      return { meta: { changes: Number(r.changes) } };
    },
  });
  return {
    prepare: stmt,
    async batch(list) {
      // like D1: the whole batch runs as one atomic step
      sql.exec("begin");
      try {
        const out = [];
        for (const s of list) {
          const r = sql.prepare(s.q).run(...s.args);
          out.push({ meta: { changes: Number(r.changes) } });
        }
        sql.exec("commit");
        return out;
      } catch (e) {
        sql.exec("rollback");
        throw e;
      }
    },
    raw: sql,
  };
}
