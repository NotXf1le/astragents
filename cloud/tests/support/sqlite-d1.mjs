import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export class SqliteD1Database {
  constructor(filename = ":memory:") {
    this.database = new DatabaseSync(filename);
    this.database.exec("PRAGMA foreign_keys = ON;");
  }

  prepare(query) {
    return new SqliteD1Statement(this.database, query, []);
  }

  async batch(statements) {
    this.database.exec("BEGIN IMMEDIATE;");
    try {
      const results = [];
      for (const statement of statements) {
        results.push(statement.runSync());
      }
      this.database.exec("COMMIT;");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK;");
      throw error;
    }
  }

  async exec(query) {
    try {
      this.database.exec(query);
      return { success: true, meta: { changes: 0 } };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
        meta: { changes: 0 },
      };
    }
  }

  close() {
    this.database.close();
  }
}

class SqliteD1Statement {
  constructor(database, query, values) {
    this.database = database;
    this.query = query;
    this.values = values;
  }

  bind(...values) {
    return new SqliteD1Statement(this.database, this.query, values);
  }

  async first(column) {
    const row = this.database.prepare(this.query).get(...this.values) ?? null;
    if (!row || column === undefined) {
      return row;
    }
    return Object.prototype.hasOwnProperty.call(row, column) ? row[column] : null;
  }

  async all() {
    const rows = this.database.prepare(this.query).all(...this.values);
    return { success: true, results: rows, meta: { changes: 0 } };
  }

  async run() {
    return this.runSync();
  }

  runSync() {
    const result = this.database.prepare(this.query).run(...this.values);
    return {
      success: true,
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
      },
    };
  }

  async raw(options = {}) {
    const rows = this.database.prepare(this.query).all(...this.values);
    if (options.columnNames) {
      const names = rows.length > 0 ? Object.keys(rows[0]) : [];
      return [names, ...rows.map((row) => names.map((name) => row[name]))];
    }
    return rows.map((row) => Object.values(row));
  }
}

export function applyMigrations(db, migrationsDirectory, maxVersion=Number.POSITIVE_INFINITY) {
  const files = fs.readdirSync(migrationsDirectory)
    .filter((name) => /^\d+_.+\.sql$/u.test(name) && Number(name.split("_")[0])<=maxVersion)
    .sort();
  for (const file of files) {
    db.database.exec(fs.readFileSync(path.join(migrationsDirectory, file), "utf8"));
  }
  return files;
}
