// Loaded before a program (`node --import`), so that what it waits for with
// `node:timers/promises` is over at once. It writes how long each wait was
// meant to be, in milliseconds.
import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";

timers.setTimeout = (async (ms: number) => void console.log(`[waits ${ms}]`)) as typeof timers.setTimeout;
syncBuiltinESMExports();
