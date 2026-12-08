// A thin layer over the database that encrypts every sealed column on the way in and checks + decrypts
// it on the way out. The rest of the server writes ordinary SQL; this layer makes it impossible to
// store a sealed value in clear text by accident (an unsupported write to a sealed column throws).
import { SEALED, DEFAULTS, TAMPERED } from './vault.js';

const ALL_SEALED_COLS = new Set(Object.values(SEALED).flatMap((s) => s.cols));
const rowIdCol = (table) => SEALED[table].rowId || 'id';

export function sealedDb(db, vault, { onTamper = defaultTamper } = {}) {
  const cache = new Map();
  const prepare = (sql) => {
    let st = cache.get(sql);
    if (!st) { st = build(sql); cache.set(sql, st); }
    return st;
  };

  function build(sql) {
    const head = sql.trimStart().slice(0, 6).toUpperCase();
    if (head === 'INSERT') return buildInsert(sql);
    if (head === 'UPDATE') return buildUpdate(sql);
    if (head === 'SELECT' || head.startsWith('WITH')) return buildSelect(sql);
    return db.prepare(sql);
  }

  // ---------------------------------------------------------------- reads
  function buildSelect(sql) {
    const st = db.prepare(sql);
    const main = (/\bFROM\s+(\w+)/i.exec(sql) || [])[1];
    const aliases = new Set([...sql.matchAll(/\bAS\s+(\w+)/gi)].map((m) => m[1]));
    const decode = (row) => (row ? openRow(row, main, aliases, sql) : row);
    return {
      get: (...a) => decode(st.get(...a)),
      all: (...a) => st.all(...a).map(decode),
      run: (...a) => st.run(...a),
    };
  }

  function openRow(row, main, aliases, sql) {
    const spec = SEALED[main];
    for (const key of Object.keys(row)) {
      const v = row[key];
      if (vault.isSealed(v)) {
        const o = vault.open(v);
        let ok = o !== TAMPERED;
        if (ok && o.col !== key && !aliases.has(key)) ok = false;
        if (ok && o.table === main && spec) {
          const rid = row[rowIdCol(main)], own = row[spec.owner];
          if (rid !== undefined && rid !== null && Number(rid) !== o.rowId) ok = false;
          if (own !== undefined && Number(own ?? 0) !== o.owner) ok = false;
        } else if (ok && row.user_id !== undefined && o.table !== main && SEALED[o.table]?.owner === 'id' && Number(row.user_id) !== o.owner) ok = false;
        if (ok) row[key] = o.value;
        else { row[key] = null; row.tampered = true; onTamper(main, key, row, sql); }
      } else if (spec && spec.cols.includes(key)) {
        // a sealed column holding clear text (or a bare NULL) was written behind the app's back
        row[key] = null; row.tampered = true; onTamper(main, key, row, sql);
      }
    }
    return row;
  }

  // ---------------------------------------------------------------- inserts
  function buildInsert(sql) {
    const m = /^\s*INSERT\s+INTO\s+(\w+)\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)([\s\S]*)$/i.exec(sql);
    const table = m?.[1] ?? (/INSERT\s+INTO\s+(\w+)/i.exec(sql) || [])[1];
    const spec = SEALED[table];
    if (!spec) return db.prepare(sql);
    if (!m) throw new Error(`sealdb: unsupported INSERT into sealed table: ${sql}`);
    const cols = m[2].split(',').map((s) => s.trim());
    const vals = m[3].split(',').map((s) => s.trim());
    if (cols.length !== vals.length) throw new Error(`sealdb: column/value mismatch: ${sql}`);
    // where each column's value comes from: a parameter index, or a literal (not allowed for sealed columns)
    let p = 0;
    const src = cols.map((c, i) => {
      if (vals[i] === '?') return { col: c, param: p++ };
      if (spec.cols.includes(c)) throw new Error(`sealdb: sealed column ${table}.${c} needs a parameter: ${sql}`);
      return { col: c };
    });
    const nParams = p;
    const ridName = rowIdCol(table);
    const addId = !cols.includes(ridName);
    const missing = spec.cols.filter((c) => !cols.includes(c));
    for (const c of missing) if (!(c in (DEFAULTS[table] || {}))) throw new Error(`sealdb: ${table}.${c} has no default: ${sql}`);
    const allCols = [...(addId ? [ridName] : []), ...cols, ...missing];
    const allVals = [...(addId ? ['?'] : []), ...vals, ...missing.map(() => '?')];
    const st = db.prepare(`INSERT INTO ${table}(${allCols.join(', ')}) VALUES (${allVals.join(', ')})${m[4]}`);
    const nextId = db.prepare(`SELECT COALESCE(MAX(${ridName}), 0) + 1 AS n FROM ${table}`);
    const paramOf = (c) => src.find((s) => s.col === c)?.param;
    return {
      run(...args) {
        if (args.length !== nParams) throw new Error(`sealdb: expected ${nParams} values: ${sql}`);
        const rid = addId ? nextId.get().n : Number(args[paramOf(ridName)]);
        const owner = spec.owner === ridName ? rid : Number(args[paramOf(spec.owner)] ?? 0);
        const out = args.slice();
        for (const s of src) if (s.param !== undefined && spec.cols.includes(s.col)) out[s.param] = vault.seal(out[s.param], table, s.col, owner, rid);
        const extra = missing.map((c) => vault.seal(DEFAULTS[table][c], table, c, owner, rid));
        return st.run(...(addId ? [rid] : []), ...out, ...extra);
      },
    };
  }

  // ---------------------------------------------------------------- updates
  function buildUpdate(sql) {
    const m = /^\s*UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)\s+WHERE\s+([\s\S]+)$/i.exec(sql);
    const table = m?.[1] ?? (/UPDATE\s+(\w+)/i.exec(sql) || [])[1];
    const spec = SEALED[table];
    if (!spec) return db.prepare(sql);
    if (!m) {
      if (spec.cols.some((c) => new RegExp(`\\b${c}\\b`).test(sql))) throw new Error(`sealdb: unsupported UPDATE: ${sql}`);
      return db.prepare(sql);
    }
    const sets = m[2].split(',').map((s) => s.trim());
    let p = 0;
    const sealedParams = [];
    for (const a of sets) {
      const [, col, expr] = /^(\w+)\s*=\s*([\s\S]+)$/.exec(a) || [];
      if (!col) throw new Error(`sealdb: cannot read SET clause: ${sql}`);
      const qs = (expr.match(/\?/g) || []).length;
      if (spec.cols.includes(col)) {
        if (expr.trim() !== '?') throw new Error(`sealdb: sealed column ${table}.${col} must be set from a parameter: ${sql}`);
        sealedParams.push({ col, param: p });
      }
      p += qs;
    }
    const plain = db.prepare(sql);
    if (!sealedParams.length) return plain;
    const ridName = rowIdCol(table);
    const where = m[3];
    const wm = new RegExp(`(?<![\\w.])${ridName}\\s*=\\s*\\?`).exec(where);
    if (!wm) throw new Error(`sealdb: updates of sealed columns must name the row by ${ridName}: ${sql}`);
    const ridParam = p + (where.slice(0, wm.index).match(/\?/g) || []).length;
    const ownerOf = db.prepare(`SELECT ${spec.owner} AS o FROM ${table} WHERE ${ridName} = ?`);
    return {
      run(...args) {
        const rid = Number(args[ridParam]);
        const owner = spec.owner === ridName ? rid : Number(ownerOf.get(rid)?.o ?? 0);
        const out = args.slice();
        for (const s of sealedParams) out[s.param] = vault.seal(out[s.param], table, s.col, owner, rid);
        return plain.run(...out);
      },
    };
  }

  /** Encrypt anything still stored in clear (databases from before encryption existed). */
  function sealLegacy() {
    let n = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [table, spec] of Object.entries(SEALED)) {
        const rid = rowIdCol(table);
        const rows = db.prepare(`SELECT ${[...new Set([rid, spec.owner, ...spec.cols])].join(', ')} FROM ${table}`).all();
        for (const r of rows) {
          const todo = spec.cols.filter((c) => !vault.isSealed(r[c]));
          if (!todo.length) continue;
          const owner = Number(r[spec.owner] ?? 0);
          db.prepare(`UPDATE ${table} SET ${todo.map((c) => `${c} = ?`).join(', ')} WHERE ${rid} = ?`)
            .run(...todo.map((c) => vault.seal(r[c], table, c, owner, r[rid])), r[rid]);
          n++;
        }
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return n;
  }

  return { prepare, exec: (s) => db.exec(s), raw: db, sealLegacy, isSealedCol: (c) => ALL_SEALED_COLS.has(c) };
}

function defaultTamper(table, col, row) {
  console.error(`[vault] tampered or forged value: ${table}.${col} row ${row.id ?? row.user_id ?? '?'}`);
}
