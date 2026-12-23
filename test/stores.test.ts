// What the server's stores must do that no tool call can show, checked on the
// stores themselves: a named exception to the one seam (README, Testing).
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { openDatabase, temporaryDatabase } from "../src/adapters/sqlite";
import { callTool, connect, resetDatabase, storage, stores } from "./mcp";

beforeEach(resetDatabase);

const addShoe = (id: string, status = "active") =>
  stores.db.prepare("INSERT INTO shoes (id, status, warn_at_miles) VALUES (?, ?, 300)").bind(id, status);

describe("the database", () => {
  it("itself refuses a write from query, whose statement check normally stops one first", async () => {
    await addShoe("trainer-blue").run();
    for (const sql of ["DELETE FROM shoes", "DROP TABLE shoes", "PRAGMA user_version = 5"]) {
      await expect(stores.db.select(sql)).rejects.toThrow(/readonly database/);
    }
    expect(await callTool(await connect(), "list_shoes")).toMatchObject({ shoes: [{ id: "trainer-blue" }] });
  });

  it("refuses a write from query when it's in memory too, and still takes the record's own", async () => {
    const db = temporaryDatabase();
    onTestFinished(() => db.close());
    const add = db.prepare("INSERT INTO shoes (id, status, warn_at_miles) VALUES (?, 'active', 300)");
    await add.bind("trainer-blue").run();
    for (const sql of ["DELETE FROM shoes", "DROP TABLE shoes", "PRAGMA user_version = 5"]) {
      await expect(db.select(sql)).rejects.toThrow(/readonly database/);
    }
    await add.bind("racer-red").run();
    expect((await db.select("SELECT id FROM shoes ORDER BY id")).rows).toEqual([["racer-red"], ["trainer-blue"]]);
  });

  it("does all of a batch or none of it, and carries on after one that fails", async () => {
    const client = await connect();
    await expect(stores.db.batch([addShoe("trainer-blue"), addShoe("racer-red", "lost")])).rejects.toThrow(/CHECK/);
    expect(await callTool(client, "list_shoes")).toMatchObject({ shoes: [] });

    await stores.db.batch([addShoe("trainer-blue"), addShoe("racer-red")]);
    expect(await callTool(client, "list_shoes")).toMatchObject({ shoes: [{ id: "racer-red" }, { id: "trainer-blue" }] });
  });

  it("gets only the migrations it hasn't had when it's opened, keeping what it holds", async () => {
    const migrations = join(import.meta.dirname, "../migrations");
    const names = readdirSync(migrations).sort();
    // An older version of the server, with every migration but the last.
    const older = join(dirname(storage.database), "older-migrations");
    mkdirSync(older);
    for (const name of names.slice(0, -1)) copyFileSync(join(migrations, name), join(older, name));

    const file = join(dirname(storage.database), "older.sqlite");
    const before = openDatabase(file, older);
    await before
      .prepare("INSERT INTO programs (id, name, kind, start_date, end_date) VALUES (1, 'Synthetic', 'bridge', '2031-01-01', '2031-01-31')")
      .run();
    before.close();

    const after = openDatabase(file);
    onTestFinished(() => after.close());
    expect((await after.select("SELECT name FROM schema_migrations ORDER BY name")).rows).toEqual(names.map((name) => [name]));
    expect((await after.select("SELECT name FROM programs")).rows).toEqual([["Synthetic"]]);
  });
});
