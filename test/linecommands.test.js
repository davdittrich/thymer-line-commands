// @ts-check
// Seam 1: the package interface driven by a fake Thymer host. One world holds the page (lines by guid,
// each in a record) and counts every line read; each host is one plugin's bundled copy of the module
// with its own events, ui, data and writer, and all copies share the one registry on globalThis.

import { test, beforeEach, afterEach, before, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as v1 from "../linecommands.js";

const REGISTRY = Symbol.for("thymer.lineCommands");
const reg = () => /** @type {any} */ (globalThis)[REGISTRY];
beforeEach(() => { delete /** @type {any} */ (globalThis)[REGISTRY]; });
afterEach(() => { mock.restoreAll(); });

/** A copy of the module with its VERSION line rewritten, loaded from a temporary directory. @param {number} version */
async function moduleAt(version) {
  const src = readFileSync(new URL("../linecommands.js", import.meta.url), "utf8");
  const out = src.replace(/^export const VERSION = \d+;$/m, `export const VERSION = ${version};`);
  assert.notEqual(out, src, "the VERSION line was rewritten");
  const file = join(mkdtempSync(join(tmpdir(), "linecommands-")), "linecommands.js");
  writeFileSync(file, out);
  return import(pathToFileURL(file).href);
}
/** The module one version above the current one. @type {any} */ let v2;
before(async () => { v2 = await moduleAt(v1.VERSION + 1); });

/** One window: the page and the hosts that hear its events. */
function world() {
  /** @type {Map<string, any>} */ const lines = new Map();
  /** @type {any[]} */ const hosts = [];
  /** @type {Promise<void> | null} */ let gate = null;
  let n = 0;
  const w = {
    lines, hosts, reads: 0,
    /** @param {string} guid @param {string | any[]} text @param {string} [record] */
    line(guid, text, record = "n1") {
      lines.set(guid, { guid, type: "text", record: { guid: record }, segments: typeof text === "string" ? [{ type: "text", text }] : text });
    },
    /** Holds every line read started from now until the returned release runs. */
    hold() {
      /** @type {() => void} */ let release = () => {};
      gate = new Promise((r) => { release = r; });
      return () => { gate = null; release(); };
    },
    /** A data seam of one copy: every read counts in the world. */
    data() {
      return { getLineItem: async (/** @type {string} */ g) => { w.reads++; if (gate) await gate; return lines.get(g) ?? null; } };
    },
    /** One event, delivered to each host at once, as Thymer starts every listener in one turn. @param {Record<string, any>} ev @param {any[]} [to] */
    deliver(ev, to = hosts.filter((h) => h.hearing)) {
      return Promise.all(to.map((h) => h.deliver(ev)));
    },
    /** A local Enter on the line `after`: one fresh lineItemGuid shared by every host that hears it. @param {string} after @param {Record<string, any>} [o] @param {any[]} [to] */
    enter(after, o = {}, to) {
      return w.deliver(w.event(after, o), to);
    },
    /** @param {string | null} after @param {Record<string, any>} [o] */
    event(after, o = {}) {
      return { source: { isLocal: true }, lineItemGuid: `new${++n}`, afterGuid: after, parentGuid: null, type: "text", recordGuid: (after && lines.get(after)?.record.guid) ?? "n1", collectionGuid: "c1", ...o };
    },
  };
  return w;
}

/**
 * One plugin's copy on the page. A listener added without the `collection` option hears only the plugin's own collection, as the SDK does.
 * @param {ReturnType<typeof world>} w @param {string} plugin
 * Its `ui` records every dropdown it creates; `ui` and `write` in the options replace the default panel and writer.
 * @param {{ mod?: any, workspace?: string, isHidden?: (collectionGuid: string | null) => boolean, events?: Record<string, any>, ui?: Record<string, any>, write?: (g: string, t: string, expected?: any) => Promise<unknown> }} [o]
 */
function host(w, plugin, { mod = v1, workspace = "w1", isHidden, events: over = {}, ui: uiOver = {}, write: writeOver } = {}) {
  /** @type {Array<{ name: string, fn: (ev: any) => any, opts: any, off: boolean }>} */ const handlers = [];
  /** @type {any[]} */ const writes = [];
  const own = `own-${plugin}`;
  const events = {
    on: (/** @type {string} */ name, /** @type {any} */ fn, /** @type {any} */ opts) => String(handlers.push({ name, fn, opts, off: false }) - 1),
    off: (/** @type {string} */ id) => { handlers[Number(id)].off = true; },
    ...over,
  };
  /** @type {Array<{ opts: any, destroyed: boolean }>} */ const dropdowns = [];
  const flags = { destroyThrows: false };
  const ui = {
    getActivePanel: () => ({ getElement: () => ({}) }),
    createDropdown: (/** @type {any} */ opts) => {
      const d = { opts, destroyed: false, destroy() { d.destroyed = true; if (flags.destroyThrows) throw new Error("destroy"); } };
      dropdowns.push(d);
      return d;
    },
    ...uiOver,
  };
  const write = writeOver ?? (async (/** @type {string} */ g, /** @type {string} */ t, /** @type {any} */ expected) => (writes.push([g, t, expected]), true));
  const lc = mod.createLineCommands({ events, ui, data: w.data(), plugin, workspace, write, isHidden });
  const h = {
    lc, handlers, writes, dropdowns, flags, hearing: true,
    /** @param {Record<string, any>} ev */
    deliver: (ev) => Promise.all(handlers.filter((x) => x.name === "lineitem.created" && !x.off && (x.opts?.collection === "*" || ev.collectionGuid === own)).map((x) => x.fn(ev))),
  };
  w.hosts.push(h);
  return h;
}

/** A command whose runs are recorded; `onRun` may edit the line like a real command. @param {string} name @param {Array<[string, string]>} runs @param {(line: any) => unknown} [onRun] */
const cmd = (name, runs, onRun) => ({ name, description: `does ${name}`, run: (/** @type {string} */ args, /** @type {any} */ line) => { runs.push([args, line.guid]); return onRun?.(line); } });
/** @param {string} text */
const seg = (text) => [{ type: "text", text }];

test("an Enter after a command line runs it once with its args and line, through one listener for every collection", async () => {
  const w = world();
  w.line("L", "!demo KEY-123");
  const h = host(w, "p1");
  /** @type {Array<[string, string]>} */ const runs = [];
  assert.equal(h.lc.register(cmd("demo", runs)), true);
  await w.enter("L");
  assert.deepEqual(runs, [["KEY-123", "L"]]);
  assert.deepEqual(h.handlers.map((x) => x.name), ["lineitem.created"]);
  assert.equal(h.handlers[0].opts.collection, "*");
});

test("Enter and claimsLine read one parse rule over plain-text segments", async () => {
  const w = world();
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("demo", runs));
  const yes = [["!demo", ""], ["!demo KEY-1", "KEY-1"], ["!demo KEY-1 complete", "KEY-1 complete"], ["!demo   x  ", "x"]];
  for (const [text, args] of yes) {
    assert.equal(p2.lc.claimsLine(seg(text)), true, text);
    w.line("L", text);
    runs.length = 0;
    await w.enter("L");
    assert.deepEqual(runs, [[args, "L"]], text);
  }
  const two = [{ type: "text", text: "!demo " }, { type: "text", text: "KEY-1" }];
  assert.equal(p2.lc.claimsLine(two), true, "two plain-text segments");
  w.line("T", two);
  runs.length = 0;
  await w.enter("T");
  assert.deepEqual(runs, [["KEY-1", "T"]]);
  const no = ["!", "!nope x", "!demoa", "x !demo", " !demo", "!Demo", "! demo", "!1a", "!demo\nx", "KEY-1", ""];
  const link = [{ type: "text", text: "!demo " }, { type: "linkobj", text: { link: "u", title: "t" } }];
  runs.length = 0;
  for (const segments of [...no.map(seg), link]) {
    assert.equal(p2.lc.claimsLine(segments), false, JSON.stringify(segments));
    w.line("N", segments);
    await w.enter("N");
  }
  assert.deepEqual(runs, [], "no command ran");
  assert.equal(p2.lc.claimsLine(/** @type {any} */ (null)), false);
});

test("an unknown name, a non-local event and a gone line run nothing", async () => {
  const w = world();
  w.line("A", "!other x");
  w.line("C", "!demo x");
  const h = host(w, "p1");
  /** @type {Array<[string, string]>} */ const runs = [];
  h.lc.register(cmd("demo", runs));
  await w.enter("A");
  await w.enter("C", { source: { isLocal: false } });
  assert.deepEqual(runs, [], "a non-local event ran nothing");
  await w.enter("gone");
  assert.deepEqual(runs, []);
  await w.enter("C"); // positive control
  assert.deepEqual(runs, [["x", "C"]]);
});

test("a line the command changed runs nothing on later Enters that name it", async () => {
  const w = world();
  w.line("L", "!demo KEY-1");
  /** @type {Array<[string, string]>} */ const runs = [];
  host(w, "p1").lc.register(cmd("demo", runs, (line) => { line.segments = [{ type: "linkobj", text: {} }]; }));
  await w.enter("L");
  await w.enter("L");
  await w.enter(null, { parentGuid: "L" });
  assert.equal(runs.length, 1);
});

test("an Enter names its command line by afterGuid, else parentGuid; without both, or without lineItemGuid, nothing runs", async () => {
  const w = world();
  w.line("L", "!demo KEY-1");
  w.line("P", "plain parent");
  const h = host(w, "p1");
  /** @type {Array<[string, string]>} */ const runs = [];
  h.lc.register(cmd("demo", runs));
  await w.enter(null, { parentGuid: "P" });
  await w.enter(null, { parentGuid: null });
  await w.enter("L", { lineItemGuid: undefined });
  await w.enter("L", { lineItemGuid: null });
  assert.deepEqual(runs, []);
  assert.equal(w.reads, 1, "only the plain parent was read");
  await w.enter(null, { parentGuid: "L" });
  assert.deepEqual(runs, [["KEY-1", "L"]]);
});

test("two copies hear one Enter: the command runs once, with one line read, whichever plugin registered it", async () => {
  const w = world();
  w.line("A", "!one x");
  w.line("B", "!two y");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const r1 = [];
  /** @type {Array<[string, string]>} */ const r2 = [];
  p1.lc.register(cmd("one", r1));
  p2.lc.register(cmd("two", r2));
  await w.enter("A");
  assert.equal(w.reads, 1);
  await w.enter("B", {}, [p1]); // only the other plugin's copy hears it
  assert.equal(w.reads, 2);
  assert.deepEqual([r1, r2], [[["x", "A"]], [["y", "B"]]]);
});

test("Enters whose events reach the copies interleaved each run once", async () => {
  const w = world();
  w.line("A", "!one x");
  w.line("B", "!one y");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("one", runs));
  const release = w.hold();
  const a = w.event("A");
  const b = w.event("B");
  const all = [p1.deliver(a), p1.deliver(b), p2.deliver(a), p2.deliver(b)];
  release();
  await Promise.all(all);
  assert.deepEqual(runs.sort(), [["x", "A"], ["y", "B"]]);
  assert.equal(w.reads, 2);
});

test("claimsLine answers through the installed handler's parser, not through a parser of its own", () => {
  const w = world();
  const h = host(w, "p1");
  /** @type {Array<[any, any]>} */ const asked = [];
  let answer = true;
  reg().handler.claims = (/** @type {any} */ segments, /** @type {any} */ copy) => (asked.push([segments, copy]), answer);
  const text = seg("not a command");
  assert.equal(h.lc.claimsLine(text), true, "the handler's yes");
  answer = false;
  assert.equal(h.lc.claimsLine(seg("!one")), false, "the handler's no");
  assert.equal(asked.length, 2);
  assert.equal(asked[0][0], text, "the segments reach the handler as given");
  assert.equal(asked[0][1], reg().copies.get("p1"), "with the asking copy's record");
});

test("register refuses a name outside the grammar, a name that is no string, a run that is no function and another plugin's live name", () => {
  const w = world();
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  for (const name of ["Demo", "1a", "-a", "a b", "", "a_b", "ä"]) assert.equal(p1.lc.register(cmd(name, [])), false, name);
  for (const name of [undefined, null, 1, {}]) assert.equal(p1.lc.register(/** @type {any} */ ({ name, description: "d", run() {} })), false, String(name));
  assert.equal(p1.lc.register(/** @type {any} */ ({ name: "ok", description: "d", run: "no" })), false);
  assert.equal(p1.lc.register(/** @type {any} */ (null)), false);
  assert.equal(p1.lc.register(cmd("a-1", [])), true);
  assert.equal(p2.lc.register(cmd("a-1", [])), false, "another plugin holds it");
  assert.equal(p1.lc.register(cmd("a-1", [])), true, "the same plugin replaces its command");
});

test("register stores the name, description, run and copy, and no other field", () => {
  const w = world();
  const p1 = host(w, "p1");
  const run = () => {};
  assert.equal(p1.lc.register(/** @type {any} */ ({ name: "x", description: "d", run, extra: 1, version: 9, plugin: "p9" })), true);
  const c = reg().commands.get("x");
  assert.deepEqual(Object.keys(c).sort(), ["copy", "description", "name", "run"]);
  assert.equal(c.run, run);
  assert.equal(c.copy, reg().copies.get("p1"));
});

test("the copy with the higher version supplies the handler, whatever the join order; on a tie the later join", () => {
  const w = world();
  host(w, "a", { mod: v2 });
  host(w, "b");
  assert.equal(reg().handler.version, v2.VERSION, "a lower version joining later does not replace it");
  delete /** @type {any} */ (globalThis)[REGISTRY];
  host(w, "c");
  host(w, "d", { mod: v2 });
  assert.equal(reg().handler.version, v2.VERSION);
  delete /** @type {any} */ (globalThis)[REGISTRY];
  host(w, "e");
  host(w, "f");
  assert.equal(reg().handler, reg().copies.get("f").handler, "tie: the later join");
  assert.notEqual(reg().copies.get("e").handler, reg().copies.get("f").handler, "each copy has its own handler");
});

test("a copy that stops hearing events without off() blocks no other copy", async () => {
  const w = world();
  w.line("A", "!one x");
  w.line("B", "!two y");
  const p1 = host(w, "p1", { mod: v2 });
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("one", runs));
  p2.lc.register(cmd("two", runs));
  p1.hearing = false; // unloaded without off(): its record and handler stay
  await w.enter("A");
  await w.enter("B");
  assert.deepEqual(runs, [["x", "A"], ["y", "B"]]);
  assert.equal(w.reads, 2);
});

test("a plugin that reloads without off() keeps one copy record and runs a command once", async () => {
  const w = world();
  w.line("L", "!demo k");
  const old = host(w, "p1");
  /** @type {Array<[string, string]>} */ const r1 = [];
  /** @type {Array<[string, string]>} */ const r2 = [];
  old.lc.register(cmd("demo", r1));
  const now = host(w, "p1");
  assert.equal(reg().copies.size, 1);
  assert.equal(old.handlers[0].off, true, "the join removed the old listener");
  assert.equal(now.lc.register(cmd("demo", r2)), true);
  await w.enter("L");
  assert.deepEqual([r1.length, r2.length], [0, 1]);
  assert.equal(w.reads, 1);
});

test("a reloaded plugin joins before the old instance's off(): the new commands, record and list stay", async () => {
  const w = world();
  w.line("L", "!demo k");
  const old = host(w, "p1");
  old.lc.register(cmd("demo", []));
  const now = host(w, "p1");
  /** @type {Array<[string, string]>} */ const runs = [];
  now.lc.register(cmd("demo", runs));
  w.line("M", "!");
  await w.enter("M", {}, [now]);
  assert.equal(now.dropdowns.length, 1, "the new record opened a list");
  const record = reg().copies.get("p1");
  old.lc.off();
  assert.equal(reg().copies.get("p1"), record);
  assert.equal(reg().handler, record.handler);
  assert.equal(now.dropdowns[0].destroyed, false, "the new record's list stays");
  assert.equal(reg().list.dropdown, now.dropdowns[0]);
  assert.equal(now.lc.claimsLine(seg("!demo k")), true);
  await w.enter("L");
  assert.deepEqual(runs, [["k", "L"]]);
});

test("off() of the copy whose handler is installed installs the next best; off() of the last copy leaves none", () => {
  const w = world();
  const a = host(w, "a");
  const b = host(w, "b", { mod: v2 });
  const c = host(w, "c");
  assert.equal(reg().handler, reg().copies.get("b").handler);
  b.lc.off();
  assert.equal(reg().handler, reg().copies.get("c").handler, "tie between a and c: the later join");
  c.lc.off();
  assert.equal(reg().handler, reg().copies.get("a").handler);
  a.lc.off();
  assert.equal(reg().handler, null);
  assert.equal(reg().copies.size, 0);
});

test("after off(), claimsLine and register return false, also while another copy remains, and the copy's commands go", async () => {
  const w = world();
  w.line("A", "!one x");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("one", runs));
  p2.lc.register(cmd("two", []));
  p1.lc.off();
  p1.lc.off(); // a second off() changes nothing
  assert.equal(p1.lc.claimsLine(seg("!two")), false);
  assert.equal(p1.lc.register(cmd("three", [])), false);
  assert.equal(p2.lc.claimsLine(seg("!two")), true);
  assert.equal(p2.lc.claimsLine(seg("!one x")), false);
  assert.deepEqual([...reg().commands.keys()], ["two"]);
  await w.enter("A");
  assert.deepEqual(runs, []);
  assert.equal(p2.lc.register(cmd("one", [])), true, "the name is free");
});

test("a handler that throws before its first await causes no unhandled rejection", async () => {
  const w = world();
  w.line("L", "!demo k");
  const h = host(w, "p1");
  reg().handler = { ...reg().handler, handle() { throw new Error("sync"); } };
  await assert.doesNotReject(h.handlers[0].fn(w.event("L")));
  reg().handler = { ...reg().handler, handle: async () => { throw new Error("async"); } };
  await assert.doesNotReject(h.handlers[0].fn(w.event("L")));
});

test("a command's rejection is swallowed and the claim still ends", async () => {
  const w = world();
  w.line("L", "!demo k");
  const h = host(w, "p1");
  h.lc.register({ name: "demo", description: "d", run: async () => { throw new Error("boom"); } });
  await assert.doesNotReject(w.enter("L"));
  assert.ok(Number.isFinite([...reg().claimed.values()][0]));
});

test("claims: an ended claim older than 10 s is dropped, one within 10 s or still running is kept", async () => {
  let now = 1000;
  mock.method(performance, "now", () => now);
  const w = world();
  w.line("L", "!demo k");
  w.line("S", "!slow k");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("demo", runs));
  /** @type {() => void} */ let finish = () => {};
  p1.lc.register(cmd("slow", runs, () => new Promise((r) => { finish = () => r(undefined); })));
  const ev = w.event("L");
  await p1.deliver(ev);
  now += 10_000;
  await p2.deliver(ev); // exactly 10 s after it ended: kept
  assert.equal(runs.length, 1);
  now += 1;
  await p2.deliver(ev); // older than 10 s: dropped, so the unchanged line runs again
  assert.equal(runs.length, 2);
  const slow = w.event("S");
  const first = p1.deliver(slow);
  await new Promise((r) => setImmediate(r));
  assert.equal(runs.length, 3, "the slow command runs");
  now += 60_000;
  await w.enter("L"); // a later claim prunes the map
  await p2.deliver(slow); // still running after 60 s: kept
  assert.equal(runs.length, 4);
  finish();
  await first;
  assert.equal(reg().claimed.get(slow.lineItemGuid), now, "the end time from performance.now()");
});

test("a hidden predicate of any live copy stops every plugin's command on its collection; a throwing one blocks nothing", async () => {
  const w = world();
  w.line("A", "!one x");
  w.line("B", "!two y");
  const p1 = host(w, "p1", { isHidden: (g) => g === "hidden-col" });
  const p2 = host(w, "p2", { isHidden: () => { throw new Error("broken"); } });
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("one", runs));
  p2.lc.register(cmd("two", runs));
  await w.enter("A", { collectionGuid: "hidden-col" });
  await w.enter("B", { collectionGuid: "hidden-col" });
  assert.deepEqual(runs, []);
  assert.equal(w.reads, 0, "checked before the read");
  await w.enter("A", { collectionGuid: "user-col" });
  await w.enter("B", { collectionGuid: "user-col" });
  assert.deepEqual(runs, [["x", "A"], ["y", "B"]]);
  p1.lc.off(); // its predicate goes with its copy record
  await w.enter("B", { collectionGuid: "hidden-col" });
  assert.equal(runs.length, 3);
});

test("a registry of the old shape upgrades in place: its commands are never live and their names are free", async () => {
  const w = world();
  w.line("L", "!demo k");
  /** @type {Array<[string, string]>} */ const old = [];
  const legacy = { version: 1, commands: new Map([["demo", { name: "demo", description: "d", plugin: "p0", run: cmd("demo", old).run, version: 1 }]]), hidden: new Map() };
  /** @type {any} */ (globalThis)[REGISTRY] = legacy;
  const h = host(w, "p1");
  assert.equal(reg(), legacy, "the same object");
  assert.equal(h.lc.claimsLine(seg("!demo k")), false);
  await w.enter("L");
  assert.deepEqual(old, []);
  /** @type {Array<[string, string]>} */ const runs = [];
  assert.equal(h.lc.register(cmd("demo", runs)), true);
  await w.enter("L");
  assert.deepEqual([old.length, runs.length], [0, 1]);
});

test("a leave that throws, at off() or at a reload, still removes the copy record, elects the next handler and leaves no live, listed or name-holding command", async () => {
  for (const how of ["off", "reload"]) {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!one x");
    const p1 = host(w, "p1");
    const p2 = host(w, "p2", { mod: v2 });
    /** @type {Array<[string, string]>} */ const runs = [];
    p2.lc.register(cmd("one", runs));
    p1.lc.register(cmd("two", []));
    reg().handler.leave = () => { throw new Error("leave"); };
    if (how === "off") p2.lc.off();
    else host(w, "p2"); // reload at version 1 without off()
    assert.equal(p2.lc.claimsLine(seg("!one x")), false, how);
    assert.equal(p1.lc.claimsLine(seg("!one x")), false, how);
    await w.enter("L");
    assert.deepEqual(runs, [], how);
    w.line("M", "!");
    await w.enter("M", {}, [p1]);
    assert.deepEqual(p1.dropdowns[0].opts.options.map((/** @type {any} */ o) => o.label), ["!two: does two"], `${how}: the departed copy's command is not listed`);
    assert.equal(p1.lc.register(cmd("one", [])), true, `${how}: the name is free`);
    assert.equal(reg().handler.version, v1.VERSION, how);
    assert.equal(reg().handler, reg().copies.get(how === "off" ? "p1" : "p2").handler, how);
    if (how === "off") assert.equal(reg().copies.has("p2"), false);
  }
});

test("an events.off that throws still removes the copy's commands, record and handler; a second off() retries the removal", async () => {
  const w = world();
  w.line("L", "!one x");
  let fail = true;
  const p1 = host(w, "p1");
  const p2 = host(w, "p2", { mod: v2, events: { off: (/** @type {string} */ id) => { if (fail) throw new Error("off"); p2.handlers[Number(id)].off = true; } } });
  /** @type {Array<[string, string]>} */ const runs = [];
  p2.lc.register(cmd("one", runs));
  assert.doesNotThrow(() => p2.lc.off());
  assert.equal(p2.handlers[0].off, false);
  assert.equal(reg().copies.has("p2"), false);
  assert.equal(reg().handler, reg().copies.get("p1").handler);
  assert.equal(reg().commands.has("one"), false);
  await w.enter("L");
  assert.deepEqual(runs, []);
  fail = false;
  p2.lc.off();
  assert.equal(p2.handlers[0].off, true);
  assert.equal(p1.lc.register(cmd("one", [])), true);
});

test("an events.on that throws leaves no registry key on a first join and no new field on an existing registry", () => {
  const w = world();
  const on = () => { throw new Error("on"); };
  assert.throws(() => host(w, "p1", { events: { on } }));
  assert.equal(REGISTRY in globalThis, false);
  /** @type {any} */ (globalThis)[REGISTRY] = { commands: new Map() };
  assert.throws(() => host(w, "p1", { events: { on } }));
  assert.deepEqual(Object.keys(reg()), ["commands"]);
});

test("a plugin at a higher version reloads at a lower version without off(): the old listener, commands, handler and list go", async () => {
  const w = world();
  w.line("L", "!one x");
  w.line("M", "!");
  const old = host(w, "p1", { mod: v2 });
  /** @type {Array<[string, string]>} */ const r1 = [];
  old.lc.register(cmd("one", r1));
  await w.enter("M", {}, [old]);
  assert.equal(old.dropdowns.length, 1, "the old copy opened a list");
  const now = host(w, "p1");
  assert.equal(old.handlers[0].off, true);
  assert.equal(old.dropdowns[0].destroyed, true, "the old list went");
  assert.equal(reg().list, null);
  assert.equal(reg().handler.version, v1.VERSION);
  assert.equal(reg().handler, reg().copies.get("p1").handler);
  assert.equal(old.lc.claimsLine(seg("!one x")), false);
  assert.equal(old.lc.register(cmd("two", [])), false);
  assert.equal(now.lc.claimsLine(seg("!one x")), false);
  await w.enter("L");
  assert.deepEqual(r1, []);
});

test("a copy replaced during its read: the Enter still runs once, through the handler installed when the read ends", async () => {
  // Order 1: the passing copy reloads during its read, and the new copy hears the same Enter afterwards.
  {
    const w = world();
    w.line("L", "!one x");
    const old = host(w, "p1");
    old.lc.register(cmd("one", []));
    const release = w.hold();
    const ev = w.event("L");
    const passing = old.deliver(ev);
    const now = host(w, "p1", { mod: v2 });
    /** @type {Array<[string, string]>} */ const runs = [];
    now.lc.register(cmd("one", runs));
    const later = now.deliver(ev);
    reg().handler.act = mock.fn(reg().handler.act);
    release();
    await Promise.all([passing, later]);
    assert.deepEqual(runs, [["x", "L"]]);
    assert.equal(reg().handler.act.mock.callCount(), 1, "the handler installed when the read ended acted");
    assert.equal(w.reads, 1);
  }
  // Order 2: the plugin that owns the command reloads during another copy's read.
  {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!one x");
    const passing = host(w, "p0");
    const old = host(w, "p1");
    old.lc.register(cmd("one", []));
    const release = w.hold();
    const done = w.enter("L");
    const now = host(w, "p1");
    /** @type {Array<[string, string]>} */ const runs = [];
    now.lc.register(cmd("one", runs));
    release();
    await done;
    assert.deepEqual(runs, [["x", "L"]]);
    assert.equal(w.reads, 1);
    void passing;
  }
});

test("every copy leaves during a read: the Enter runs nothing and throws nothing", async () => {
  const w = world();
  w.line("L", "!one x");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  /** @type {Array<[string, string]>} */ const runs = [];
  p1.lc.register(cmd("one", runs));
  const release = w.hold();
  const done = w.enter("L");
  p1.lc.off();
  p2.lc.off();
  release();
  await assert.doesNotReject(done);
  assert.deepEqual(runs, []);
  assert.equal(reg().handler, null);
});

test("a created line of a type no key press makes runs nothing; text, task, ulist and an untyped event run the command", async () => {
  const w = world();
  w.line("L", "!one x");
  const h = host(w, "p1");
  /** @type {Array<[string, string]>} */ const runs = [];
  h.lc.register(cmd("one", runs));
  for (const type of ["transclusion", "ref", "query", "image", "file", "media", "artifact", "table", "table-row", "table-cell", "app", "gplugin", "document", "error"]) await w.enter("L", { type });
  assert.deepEqual(runs, []);
  assert.equal(w.reads, 0);
  for (const type of ["text", "task", "ulist", "olist", undefined]) await w.enter("L", { type });
  assert.equal(runs.length, 5);
});

test("a line moved into another record during the read runs nothing", async () => {
  const w = world();
  w.line("L", "!one x", "n1");
  const h = host(w, "p1");
  /** @type {Array<[string, string]>} */ const runs = [];
  h.lc.register(cmd("one", runs));
  const release = w.hold();
  const done = w.enter("L");
  w.lines.get("L").record = { guid: "n2" };
  release();
  await done;
  assert.deepEqual(runs, []);
  await w.enter("L", { recordGuid: "n2" }); // positive control: the line sits in the event's record
  assert.equal(runs.length, 1);
});

test("a record of another workspace is never live: its command does not run, its name is free, its handler is not elected", async () => {
  const w = world();
  w.line("L", "!one x");
  const other = host(w, "p2", { mod: v2, workspace: "w2" });
  /** @type {Array<[string, string]>} */ const r2 = [];
  other.lc.register(cmd("one", r2));
  const h = host(w, "p1");
  assert.equal(reg().handler, reg().copies.get("p1").handler, "the higher version of another workspace is not elected");
  assert.equal(h.lc.claimsLine(seg("!one x")), false);
  await w.enter("L", {}, [h]);
  assert.deepEqual(r2, []);
  /** @type {Array<[string, string]>} */ const r1 = [];
  assert.equal(h.lc.register(cmd("one", r1)), true);
  await w.enter("L", {}, [h]);
  assert.deepEqual(r1, [["x", "L"]]);
});

test("the module exports createLineCommands and VERSION 2 only", () => {
  assert.deepEqual(Object.keys(v1).sort(), ["VERSION", "createLineCommands"]);
  assert.equal(v1.VERSION, 2);
});

const DEPENDENCY = /^\s*import\b|\bimport\s*\(|\brequire\s*\(|^\s*export\s+(?:\*|\{[^}]*\})[^;]*\bfrom\b/m;

test("the module imports nothing", () => {
  const forms = [
    'import x from "a";',
    'import "a";',
    'const m = await import("a");',
    'const r = require("a");',
    'export { a } from "b";',
    'export * from "b";',
    "export {\n  a,\n} from \"b\";",
  ];
  for (const c of forms) assert.equal(DEPENDENCY.test(c), true, `missed: ${c}`);
  for (const c of ["export const a = 1;", "export function f() {}", "// the module imports nothing"]) {
    assert.equal(DEPENDENCY.test(c), false, `false hit: ${c}`);
  }
  const src = readFileSync(new URL("../linecommands.js", import.meta.url), "utf8");
  assert.equal(DEPENDENCY.test(src), false);
});

/** The pick of the option labelled for `name`; the returned promise ends when the whole pick ends. @param {{ opts: any }} d @param {string} name */
const pick = (d, name) => d.opts.options.find((/** @type {any} */ o) => o.label.startsWith(`!${name}:`)).onSelected();
const dropdownsOf = (/** @type {any[]} */ hosts) => hosts.flatMap((h) => h.dropdowns);

test("a lone ! opens one list of every live command, labelled !name: description, however many copies hear it", async () => {
  const w = world();
  w.line("L", "!");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  p1.lc.register(cmd("one", []));
  p2.lc.register(cmd("two", []));
  await w.enter("L");
  const all = dropdownsOf([p1, p2]);
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].opts.options.map((/** @type {any} */ o) => o.label).sort(), ["!one: does one", "!two: does two"]);
  assert.ok(all[0].opts.attachedTo, "anchored to the panel element");
});

test("a copy that departs while its read is pending opens the list through its plugin's current record, or no list without one", async () => {
  {
    const w = world();
    w.line("L", "!");
    const old = host(w, "p1");
    host(w, "p2").lc.register(cmd("two", []));
    const release = w.hold();
    const done = w.enter("L", {}, [old]);
    const now = host(w, "p1");
    release();
    await done;
    assert.equal(old.dropdowns.length, 0, "the departed record opens nothing");
    assert.equal(now.dropdowns.length, 1, "the plugin's current record opens the list");
  }
  {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!");
    const p1 = host(w, "p1");
    const p2 = host(w, "p2");
    p2.lc.register(cmd("two", []));
    const release = w.hold();
    const done = w.enter("L", {}, [p1]);
    p1.lc.off();
    release();
    await assert.doesNotReject(done);
    assert.equal(dropdownsOf([p1, p2]).length, 0, "no record of the plugin is left");
  }
});

test("a lone ! with no live command opens no list and keeps the open one", async () => {
  const w = world();
  w.line("L", "!");
  w.line("M", "!");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  await w.enter("L", {}, [p2]);
  assert.equal(p2.dropdowns.length, 0, "no command at all");
  p1.lc.register(cmd("one", []));
  await w.enter("M", {}, [p2]);
  assert.equal(p2.dropdowns.length, 1);
  p1.lc.off();
  w.line("N", "!");
  await w.enter("N", {}, [p2]);
  assert.equal(p2.dropdowns.length, 1, "the last command left, so no new list");
  assert.equal(p2.dropdowns[0].destroyed, false, "the open list stays");
});

test("a lone ! with no panel element opens no list and keeps the open one", async () => {
  const w = world();
  w.line("L", "!");
  w.line("M", "!");
  const p1 = host(w, "p1");
  const noPanel = host(w, "p2", { ui: { getActivePanel: () => null } });
  const noElement = host(w, "p3", { ui: { getActivePanel: () => ({ getElement: () => null }) } });
  p1.lc.register(cmd("one", []));
  await w.enter("L", {}, [p1]);
  await w.enter("M", {}, [noPanel]);
  w.line("N", "!");
  await w.enter("N", {}, [noElement]);
  assert.equal(dropdownsOf([noPanel, noElement]).length, 0);
  assert.equal(p1.dropdowns.length, 1);
  assert.equal(p1.dropdowns[0].destroyed, false, "the open list stays");
});

test("a pick of another plugin's command re-reads the line and writes !name through that plugin's writer with the list's segments as expected, whichever copy passes the Enter", async () => {
  for (const [passing, owning] of [["p1", "p2"], ["p2", "p1"]]) {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!");
    const hosts = { p1: host(w, "p1"), p2: host(w, "p2") };
    const lister = hosts[/** @type {"p1" | "p2"} */ (passing)];
    const owner = hosts[/** @type {"p1" | "p2"} */ (owning)];
    owner.lc.register(cmd("two", []));
    await w.enter("L", {}, [lister]);
    const reads = w.reads;
    await pick(lister.dropdowns[0], "two");
    assert.deepEqual(owner.writes, [["L", "!two", seg("!")]], `${passing} passes, ${owning} owns`);
    assert.deepEqual(lister.writes, [], "never through the listing copy's writer");
    assert.equal(w.reads, reads + 1, "one re-read at pick time");
  }
});

test("a pick passes the segments of the open list, though Thymer edits the line's own segments in place afterwards", async () => {
  const w = world();
  w.line("L", "!");
  const p1 = host(w, "p1");
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  const live = w.lines.get("L").segments;
  live[0].text = "!edited in place"; // an element of the array
  live.push({ type: "text", text: " and more" }); // the array itself
  await pick(p1.dropdowns[0], "one");
  assert.deepEqual(p1.writes, [["L", "!one", seg("!")]]);
});

test("a writer that honours expected refuses a line edited in place while the list was open", async () => {
  const w = world();
  w.line("L", "!");
  const p1 = host(w, "p1", {
    write: async (g, t, expected) => {
      const line = w.lines.get(g);
      if (JSON.stringify(line.segments) !== JSON.stringify(expected)) return false;
      line.segments = seg(t);
      return true;
    },
  });
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  w.lines.get("L").segments[0].text = "!edited in place";
  await pick(p1.dropdowns[0], "one");
  assert.deepEqual(w.lines.get("L").segments, seg("!edited in place"), "the user's edit survives the pick");
});

test("a list opens and a pick writes on a line whose text segment holds an object, copied without a throw", async () => {
  const w = world();
  // Thymer types an object `text` for link, ref and mention segments; one that String() reads as "" keeps the line a lone "!".
  const object = { href: "https://example.com", toString: () => "", onClick() {} };
  w.line("L", [{ type: "text", text: "!" }, { type: "text", text: object }]);
  const p1 = host(w, "p1");
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  assert.equal(p1.dropdowns.length, 1, "the list opens");
  await pick(p1.dropdowns[0], "one");
  assert.equal(p1.writes.length, 1, "the pick writes");
  assert.deepEqual(p1.writes[0][2], [{ type: "text", text: "!" }, { type: "text", text: { href: "https://example.com" } }], "expected is the JSON copy of the segments");
});

test("a pick after the line moved to another record or went writes nothing", async () => {
  for (const change of [(/** @type {any} */ w) => w.line("L", "!", "n2"), (/** @type {any} */ w) => w.lines.delete("L")]) {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!");
    const p1 = host(w, "p1");
    p1.lc.register(cmd("one", []));
    await w.enter("L");
    change(w);
    await pick(p1.dropdowns[0], "one");
    assert.deepEqual(p1.writes, []);
  }
});

test("a refused, a rejecting and a throwing writer cause no unhandled error", async () => {
  const writers = [async () => false, async () => { throw new Error("async"); }, () => { throw new Error("sync"); }];
  for (const write of writers) {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!");
    const p1 = host(w, "p1", { write: /** @type {any} */ (write) });
    p1.lc.register(cmd("one", []));
    await w.enter("L");
    await assert.doesNotReject(pick(p1.dropdowns[0], "one"));
  }
});

test("off() closes only the list its own copy opened", async () => {
  const w = world();
  w.line("L", "!");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  p1.lc.register(cmd("one", []));
  await w.enter("L", {}, [p1]);
  p2.lc.off();
  assert.equal(p1.dropdowns[0].destroyed, false);
  p1.lc.off();
  assert.equal(p1.dropdowns[0].destroyed, true);
});

test("a pick of a command whose plugin left after the list opened writes nothing", async () => {
  const w = world();
  w.line("L", "!");
  const p1 = host(w, "p1");
  const p2 = host(w, "p2");
  p2.lc.register(cmd("two", []));
  await w.enter("L", {}, [p1]);
  p2.lc.off();
  await pick(p1.dropdowns[0], "two");
  assert.deepEqual([...p1.writes, ...p2.writes], []);
});

test("a pick writes after its own plugin registers the command's name again while the list is open", async () => {
  const w = world();
  w.line("L", "!");
  const p1 = host(w, "p1");
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  assert.equal(p1.lc.register(cmd("one", [])), true, "the same plugin replaces its command");
  await pick(p1.dropdowns[0], "one");
  assert.deepEqual(p1.writes, [["L", "!one", seg("!")]]);
});

test("a pick acts only while its list is the open one, and only once", async () => {
  const w = world();
  w.line("L", "!");
  w.line("M", "!");
  const p1 = host(w, "p1");
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  await w.enter("M");
  const [first, second] = p1.dropdowns;
  await pick(first, "one");
  assert.deepEqual(p1.writes, [], "a replaced list picks nothing");
  await pick(second, "one");
  assert.deepEqual(p1.writes, [["M", "!one", seg("!")]]);
  await pick(second, "one");
  assert.equal(p1.writes.length, 1, "a closed list picks nothing");
});

test("a pick after a line change is refused by a writer that honours expected; an unchanged line is written", async () => {
  /** @param {ReturnType<typeof world>} w */
  const honouring = (w) => async (/** @type {string} */ g, /** @type {string} */ t, /** @type {any} */ expected) => {
    const line = w.lines.get(g);
    if (JSON.stringify(line.segments) !== JSON.stringify(expected)) return false;
    line.segments = seg(t);
    return true;
  };
  for (const edit of [false, true]) {
    delete /** @type {any} */ (globalThis)[REGISTRY];
    const w = world();
    w.line("L", "!");
    const p1 = host(w, "p1", { write: honouring(w) });
    p1.lc.register(cmd("one", []));
    await w.enter("L");
    if (edit) w.lines.get("L").segments = seg("!edited while the list was open");
    await pick(p1.dropdowns[0], "one");
    assert.deepEqual(w.lines.get("L").segments, edit ? seg("!edited while the list was open") : seg("!one"));
  }
});

test("a pick closes the list before it writes", async () => {
  const w = world();
  w.line("L", "!");
  /** @type {any} */ let d;
  /** @type {boolean | null} */ let closedAtWrite = null;
  const p1 = host(w, "p1", { write: async () => { closedAtWrite = d.destroyed; return true; } });
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  d = p1.dropdowns[0];
  await pick(d, "one");
  assert.equal(closedAtWrite, true);
});

test("a lone ! closes the open list, also when its destroy throws", async () => {
  const w = world();
  w.line("L", "!");
  w.line("M", "!");
  const p1 = host(w, "p1");
  p1.lc.register(cmd("one", []));
  await w.enter("L");
  p1.flags.destroyThrows = true;
  await w.enter("M");
  assert.equal(p1.dropdowns.length, 2, "the new list opens");
  assert.equal(p1.dropdowns[0].destroyed, true, "the open one closed");
  assert.equal(p1.dropdowns[1].destroyed, false);
});
