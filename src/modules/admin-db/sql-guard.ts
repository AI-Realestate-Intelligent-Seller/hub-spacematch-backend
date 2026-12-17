// What Kohda's database tool accepts: one statement at a time, and only reads or row changes. The database login
// (kohda_admin, migration 0047) is the real limit; this stops a second statement riding along (postgres.js runs a
// parameterless query with the simple protocol, which accepts several) and keeps each route to its own kind.
import { badRequest } from "../../utils/http-error.js";

export type StatementKind = "read" | "write";

const READ = new Set(["select", "with", "table", "explain", "values", "show"]);
const WRITE = new Set(["insert", "update", "delete"]);

/** The text with strings, quoted names and comments blanked out (same length), so only real SQL is left. */
export function code(sql: string): string {
  let out = "";
  let i = 0;
  const blank = (to: number) => {
    out += " ".repeat(to - i);
    i = to;
  };
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];
    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      blank(end < 0 ? sql.length : end);
    } else if (c === "/" && next === "*") {
      let depth = 0;
      let j = i;
      do {
        if (sql.startsWith("/*", j)) (depth++, (j += 2));
        else if (sql.startsWith("*/", j)) (depth--, (j += 2));
        else j++;
      } while (depth > 0 && j < sql.length);
      blank(j);
    } else if (c === "'" || c === '"') {
      // 'it''s' and "a""b": a doubled quote stays inside. E'…' strings also escape with a backslash.
      const escapes = c === "'" && /[eE]/.test(sql[i - 1] ?? "") && !/\w/.test(sql[i - 2] ?? "");
      let j = i + 1;
      while (j < sql.length) {
        if (escapes && sql[j] === "\\") j += 2;
        else if (sql[j] === c && sql[j + 1] === c) j += 2;
        else if (sql[j] === c) break;
        else j++;
      }
      blank(Math.min(j + 1, sql.length));
    } else if (c === "$" && !/\w/.test(sql[i - 1] ?? "")) {
      const tag = /^\$([A-Za-z_]\w*)?\$/.exec(sql.slice(i));
      if (!tag) {
        out += c;
        i++;
        continue;
      }
      const end = sql.indexOf(tag[0], i + tag[0].length);
      blank(end < 0 ? sql.length : end + tag[0].length);
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** "read" or "write" for one statement; anything else is refused with a sentence Kohda can act on. */
export function statementKind(sql: string): StatementKind {
  const bare = code(sql).trim();
  if (!bare) throw badRequest("The SQL is empty.");
  const semi = bare.indexOf(";");
  if (semi >= 0 && bare.slice(semi + 1).trim()) throw badRequest("Send one statement at a time (no ; between statements).");
  const first = /^[A-Za-z]+/.exec(bare)?.[0]?.toLowerCase() ?? "";
  if (READ.has(first)) return "read";
  if (WRITE.has(first)) return "write";
  throw badRequest(`Kohda can't run ${first ? first.toUpperCase() : "that"} statements here: only reads (SELECT, WITH) and row changes (INSERT, UPDATE, DELETE). Tables are added through the Coding desk.`);
}
