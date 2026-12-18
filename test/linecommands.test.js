// @ts-check
// The shared line-command protocol: "!name args" plus Enter. Each test builds
// one fake page (a map of lines) and one host per fake plugin; a host has its own events, ui and
// write, like a plugin's bundled copy of the module, and all of them share the one registry.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createLineCommands, parse, textOf } from "../linecommands.js";

const REGISTRY = Symbol.for("thymer.lineCommands");
beforeEach(() => { delete /** @type {any} */ (globalThis)[REGISTRY]; });

/** @param {string} guid @param {string} text */
const mkLine = (guid, text) => ({ guid, segments: [{ type: "text", text }] });

/** A page: the lines by guid, and the data seam the module reads through. @param {Record<string, string>} texts */
function page(texts) {
  /** @type {Map<string, any>} */ const lines = new Map(Object.entries(texts).map(([g, t]) => [g, mkLine(g, t)]));
  return { lines, data: { getLineItem: async (/** @type {string} */ g) => lines.get(g) ?? null } };
}

/**
 * One plugin's copy of the module on the page: its own event capture, ui and write.
 * @param {ReturnType<typeof page>} pg @param {string} plugin @param {{ version?: number, element?: any, isHidden?: (collectionGuid: string | null) => boolean }} [o]
 */
function host(pg, plugin, { version, element = {}, isHidden } = {}) {
  /** @type {Array<{ name: string, fn: (ev: any) => any, opts: any, off: boolean }>} */ const handlers = [];
  /** @type {any[]} */ const dropdowns = [];
  /** @type {Array<[string, string]>} */ const writes = [];
  const events = { on: (/** @type {string} */ name, /** @type {any} */ fn, /** @type {any} */ opts) => handlers.push({ name, fn, opts, off: false }) - 1, off: (/** @type {number} */ id) => { handlers[id].off = true; } };
  const ui = {
    getActivePanel: () => ({ getElement: () => element }),
    createDropdown: (/** @type {any} */ o) => { const d = { o, destroyed: false, destroy() { d.destroyed = true; } }; dropdowns.push(d); return d; },
  };
  const write = async (/** @type {string} */ g, /** @type {string} */ t) => (writes.push([g, t]), true);
  const lc = createLineCommands({ events: /** @type {any} */ (events), ui: /** @type {any} */ (ui), data: /** @type {any} */ (pg.data), plugin, write, version, isHidden });
  /** Delivers one event to this plugin's live handlers and waits for them. @param {string} name @param {Record<string, any>} ev */
  const fire = async (name, ev) => { await Promise.all(handlers.filter((h) => h.name === name && !h.off).map((h) => h.fn({ source: { isLocal: true }, ...ev }))); };
  /** @param {string} after the line the new line comes after @param {string} [collectionGuid] */
  const enter = (after, collectionGuid) => fire("lineitem.created", { lineItemGuid: "new", afterGuid: after, parentGuid: null, type: "text", collectionGuid });
  return { lc, handlers, dropdowns, writes, fire, enter };
}

/** A command whose runs are recorded; `onRun` may edit the page like the real command does. @param {string} name @param {Array<[string, any]>} runs @param {(line: any) => void} [onRun] */
const cmd = (name, runs, onRun) => ({ name, description: `does ${name}`, run: (/** @type {string} */ args, /** @type {any} */ line) => { runs.push([args, line.guid]); onRun?.(line); } });

test("parse reads !name args and the lone !, and refuses every other text", () => {
  assert.deepEqual(parse("!jira ABC-123"), { name: "jira", args: "ABC-123" });
  assert.deepEqual(parse("!jira ABC-123 complete"), { name: "jira", args: "ABC-123 complete" });
  assert.deepEqual(parse("!jira"), { name: "jira", args: "" });
  assert.deepEqual(parse("!jira   x  "), { name: "jira", args: "x" });
  assert.deepEqual(parse("!"), { name: null, args: "" });
  for (const text of ["!Jira x", "! jira", "text !jira x", "jira", "", "!1a", "!jira\nx"]) assert.equal(parse(text), null, JSON.stringify(text));
  assert.equal(textOf([{ type: "text", text: "!a " }, { type: "text", text: "b" }]), "!a b");
  assert.equal(textOf([{ type: "text", text: "!a" }, { type: "linkobj", text: {} }]), null, "a line with a link is no command");
});

test("run fires once on the created event of the command line, with its args and line", async () => {
  const pg = page({ L: "!jira ABC-123" });
  const h = host(pg, "p1");
  /** @type {Array<[string, any]>} */ const runs = [];
  assert.notEqual(h.lc.register(cmd("jira", runs)), false);
  await h.enter("L");
  assert.deepEqual(runs, [["ABC-123", "L"]]);
  assert.deepEqual(h.handlers.map((x) => x.name), ["lineitem.created"], "no listener on updated events");
  assert.equal(h.handlers[0].opts.collection, "*");
});

test("an unregistered name, a text that is no command and a non-local event run nothing", async () => {
  const pg = page({ A: "!other x", B: "see !jira x", C: "!jira x", D: "!Jira x" });
  const h = host(pg, "p1");
  /** @type {Array<[string, any]>} */ const runs = [];
  h.lc.register(cmd("jira", runs));
  for (const g of ["A", "B", "D"]) await h.enter(g);
  await h.fire("lineitem.created", { source: { isLocal: false }, afterGuid: "C", parentGuid: null });
  await h.fire("lineitem.updated", { afterGuid: "C", lineItemGuid: "C" });
  await h.enter("gone"); // a line that no longer exists
  assert.deepEqual(runs, []);
  await h.enter("C"); // positive control: the same shape, local and created
  assert.deepEqual(runs, [["x", "C"]]);
});

test("after a run the line is the link, so a later created event with that afterGuid runs nothing (F8)", async () => {
  const pg = page({ L: "!jira ABC-1" });
  const h = host(pg, "p1");
  /** @type {Array<[string, any]>} */ const runs = [];
  h.lc.register(cmd("jira", runs, (line) => { line.segments = [{ type: "linkobj", text: { link: "u", title: "ABC-1 t" } }]; }));
  await h.enter("L");
  await h.enter("L"); // the transclusion child, then the next Enter, both name L
  await h.fire("lineitem.created", { afterGuid: null, parentGuid: "L" });
  assert.equal(runs.length, 1, "fires once per line");
});

test("a created event with parentGuid = the command line and afterGuid null fires once (F5)", async () => {
  const pg = page({ L: "!jira ABC-1", P: "plain parent" });
  const h = host(pg, "p1");
  /** @type {Array<[string, any]>} */ const runs = [];
  h.lc.register(cmd("jira", runs));
  await h.fire("lineitem.created", { afterGuid: null, parentGuid: "P" }); // the first child of an ordinary line
  await h.fire("lineitem.created", { afterGuid: null, parentGuid: null });
  assert.deepEqual(runs, []);
  await h.fire("lineitem.created", { afterGuid: null, parentGuid: "L" });
  assert.deepEqual(runs, [["ABC-1", "L"]]);
});

test("two plugins share one registry and each runs only its own names", async () => {
  const pg = page({ A: "!one x", B: "!two y" });
  const p1 = host(pg, "p1");
  const p2 = host(pg, "p2");
  /** @type {Array<[string, any]>} */ const r1 = [];
  /** @type {Array<[string, any]>} */ const r2 = [];
  p1.lc.register(cmd("one", r1));
  p2.lc.register(cmd("two", r2));
  for (const g of ["A", "B"]) await Promise.all([p1.enter(g), p2.enter(g)]); // Thymer delivers each event to both
  assert.deepEqual(r1, [["x", "A"]]);
  assert.deepEqual(r2, [["y", "B"]]);
});

test("a name another plugin holds gives false; the same guid replaces its entry (F6)", async () => {
  const pg = page({ L: "!jira k" });
  const p1 = host(pg, "p1");
  const p2 = host(pg, "p2");
  /** @type {Array<[string, any]>} */ const r1 = [];
  /** @type {Array<[string, any]>} */ const r2 = [];
  /** @type {Array<[string, any]>} */ const r3 = [];
  assert.equal(typeof p1.lc.register(cmd("jira", r1)), "function");
  assert.equal(p2.lc.register(cmd("jira", r2)), false);
  const reload = host(pg, "p1"); // a hot reload or a dev copy: the same guid
  assert.equal(typeof reload.lc.register(cmd("jira", r3)), "function");
  await Promise.all([p1.enter("L"), reload.enter("L")]); // the old copy still listens until its unload
  assert.deepEqual([r1.length, r2.length, r3.length], [0, 0, 1], "only the copy that holds the entry runs");
  p1.lc.off(); // the old copy leaves: the new entry stays
  await reload.enter("L");
  assert.equal(r3.length, 2);
});

test("a loader with a higher version upgrades the registry in place and keeps both plugins' entries", () => {
  const pg = page({});
  const p1 = host(pg, "p1", { version: 1 });
  p1.lc.register(cmd("one", []));
  const reg = /** @type {any} */ (globalThis)[REGISTRY];
  const p2 = host(pg, "p2", { version: 2 });
  p2.lc.register(cmd("two", []));
  assert.equal(/** @type {any} */ (globalThis)[REGISTRY], reg, "the same object");
  assert.equal(reg.version, 2);
  assert.deepEqual([...reg.commands.keys()], ["one", "two"]);
  host(pg, "p3", { version: 1 }); // a lower version never downgrades
  assert.equal(reg.version, 2);
});

test("off removes only this plugin's entries and listener; the other plugin keeps its own (F7)", async () => {
  const pg = page({ A: "!one x", B: "!two y" });
  const p1 = host(pg, "p1");
  const p2 = host(pg, "p2");
  /** @type {Array<[string, any]>} */ const r1 = [];
  /** @type {Array<[string, any]>} */ const r2 = [];
  p1.lc.register(cmd("one", r1));
  p2.lc.register(cmd("two", r2));
  p1.lc.off();
  const reg = /** @type {any} */ (globalThis)[REGISTRY];
  assert.deepEqual([...reg.commands.keys()], ["two"]);
  await Promise.all([p1.enter("A"), p2.enter("B")]);
  assert.deepEqual([r1.length, r2.length], [0, 1]);
  assert.equal(p1.lc.claims("!one x"), false);
  assert.equal(p2.lc.claims("!two"), true);
});

test("claims is true for a registered name alone or with a space and args, of any plugin", () => {
  const pg = page({});
  const p1 = host(pg, "p1");
  const p2 = host(pg, "p2");
  p1.lc.register(cmd("jira", []));
  for (const text of ["!jira", "!jira ABC-1", "!jira ABC-1 complete"]) assert.equal(p2.lc.claims(text), true, text);
  for (const text of ["!", "!nope x", "!jiraa", "x !jira", " !jira", "!Jira", "ABC-1"]) assert.equal(p2.lc.claims(text), false, text);
});

test("a lone ! lists every plugin's commands in one dropdown, opened by the derived lister only", async () => {
  const pg = page({ L: "!" });
  const element = { id: "panel" };
  const p1 = host(pg, "p1", { element });
  const p2 = host(pg, "p2", { element });
  p1.lc.register(cmd("one", []));
  p2.lc.register(cmd("two", []));
  await Promise.all([p1.enter("L"), p2.enter("L")]);
  assert.equal(p1.dropdowns.length + p2.dropdowns.length, 1, "one list for the whole page");
  assert.equal(p1.dropdowns.length, 1, "equal versions: the first registered lists");
  const d = p1.dropdowns[0];
  assert.equal(d.o.attachedTo, element);
  assert.deepEqual(d.o.options.map((/** @type {any} */ o) => o.label), ["!one: does one", "!two: does two"]);
});

test("the lister is the highest version, then registration order, derived at Enter time with no handover (F7)", async () => {
  const pg = page({ L: "!" });
  const old = host(pg, "old", { version: 1 });
  const fresh = host(pg, "fresh", { version: 2 });
  const late = host(pg, "late", { version: 2 });
  old.lc.register(cmd("a", []));
  fresh.lc.register(cmd("b", []));
  late.lc.register(cmd("c", []));
  const all = [old, fresh, late];
  await Promise.all(all.map((x) => x.enter("L")));
  assert.deepEqual(all.map((x) => x.dropdowns.length), [0, 1, 0], "highest version wins; the tie goes to the earlier registration");
  fresh.lc.off(); // unloads with no handover
  await Promise.all(all.map((x) => x.enter("L")));
  assert.deepEqual(all.map((x) => x.dropdowns.length), [0, 1, 1], "the next participant lists");
});

test("selecting a command writes !name into the line through the write parameter and destroys the list", async () => {
  const pg = page({ L: "!" });
  const h = host(pg, "p1");
  h.lc.register(cmd("one", []));
  h.lc.register(cmd("two", []));
  await h.enter("L");
  h.dropdowns[0].o.options[1].onSelected();
  assert.deepEqual(h.writes, [["L", "!two"]]);
  assert.equal(h.dropdowns[0].destroyed, true);
  assert.equal(/** @type {any} */ (pg.lines.get("L")).segments[0].text, "!", "the module itself writes nothing to the page");
  await h.enter("L");
  await h.enter("L");
  assert.deepEqual(h.dropdowns.map((d) => d.destroyed), [true, true, false], "a new list closes the held one");
  h.lc.off();
  assert.equal(h.dropdowns[2].destroyed, true, "off destroys the open list");
});

test("a lone ! with no panel element opens no list", async () => {
  const pg = page({ L: "!" });
  const h = host(pg, "p1", { element: null });
  h.lc.register(cmd("one", []));
  await h.enter("L");
  assert.equal(h.dropdowns.length, 0);
});

test("a created event in a collection any plugin registers as hidden runs no command and opens no list, in every copy", async () => {
  const pg = page({ A: "!one x", B: "!two y", E: "!" });
  const p1 = host(pg, "p1", { isHidden: (g) => g === "hidden-col" });
  const p2 = host(pg, "p2");
  /** @type {Array<[string, any]>} */ const r1 = [];
  /** @type {Array<[string, any]>} */ const r2 = [];
  p1.lc.register(cmd("one", r1));
  p2.lc.register(cmd("two", r2));
  for (const g of ["A", "B", "E"]) await Promise.all([p1.enter(g, "hidden-col"), p2.enter(g, "hidden-col")]);
  assert.deepEqual([r1.length, r2.length], [0, 0]);
  assert.deepEqual([p1.dropdowns.length, p2.dropdowns.length], [0, 0]);
  for (const g of ["A", "B", "E"]) await Promise.all([p1.enter(g, "user-col"), p2.enter(g, "user-col")]); // positive control
  assert.deepEqual([r1.length, r2.length], [1, 1]);
  assert.equal(p1.dropdowns.length + p2.dropdowns.length, 1);
});

test("off removes this plugin's hidden predicate, so its collection is a user collection again", async () => {
  const pg = page({ B: "!two y" });
  const p1 = host(pg, "p1", { isHidden: (g) => g === "hidden-col" });
  const p2 = host(pg, "p2");
  /** @type {Array<[string, any]>} */ const r2 = [];
  p2.lc.register(cmd("two", r2));
  const reg = /** @type {any} */ (globalThis)[REGISTRY];
  await p2.enter("B", "hidden-col");
  assert.equal(r2.length, 0);
  assert.equal(typeof reg.hidden.get("p1"), "function");
  p1.lc.off();
  await p2.enter("B", "hidden-col");
  assert.equal(r2.length, 1);
  assert.equal(reg.hidden.has("p1"), false);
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
