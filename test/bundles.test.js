// @ts-check
// Seam 2: two plugins, each bundling its own copy of the package with esbuild, run in one node:vm context.
// A same-graph import would share one module instance, so only separate bundles prove the cross-copy promises.
// The bundle of the higher version marks its list labels, so a test sees which copy built a list.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { build } from "esbuild";

const SRC = fileURLToPath(new URL("../linecommands.js", import.meta.url));
const FROZEN = readFileSync(fileURLToPath(new URL("./fixtures/v1.0.0.js", import.meta.url)), "utf8");
const MARK = "[higher] ";
/** The VERSION of the current source. */
const CURRENT = Number(/^export const VERSION = (\d+);$/m.exec(readFileSync(SRC, "utf8"))?.[1]);
/** The entry of a fake plugin's bundle. */
const PLUGIN = `
import { VERSION, createLineCommands } from SRC;
export { VERSION };
export function start(deps) {
  /** @type {string[][]} */ const runs = [];
  const lc = createLineCommands(deps);
  return { lc, runs, add: (name) => lc.register({ name, description: \`does \${name}\`, run: (args, line) => { runs.push([args, line.guid]); } }) };
}`;

/**
 * One fake plugin bundled as an IIFE on its own global. The plugin lives inside the bundle: it creates its copy of the
 * module and adds commands whose `run` records into the bundle's own `runs`. The load transform raises VERSION and
 * marks list labels for the copy that asks for it; each replacement must hit, or the test would prove nothing.
 * @param {string} dir @param {string} globalName @param {number} version @param {boolean} marked
 */
async function bundle(dir, globalName, version, marked) {
  await build({
    stdin: { contents: PLUGIN.replace("SRC", JSON.stringify(SRC)), resolveDir: "/", loader: "js" },
    bundle: true, outfile: join(dir, `${globalName}.js`), format: "iife", globalName, logLevel: "silent",
    plugins: [{
      name: "transform",
      setup(b) {
        b.onLoad({ filter: /linecommands\.js$/ }, (args) => {
          const src = readFileSync(args.path, "utf8");
          let code = src.replace(/^export const VERSION = \d+;$/m, `export const VERSION = ${version};`);
          if (marked) code = code.replace("label: `!${c.name}", `label: \`${MARK}!\${c.name}`);
          assert.equal(code === src, version === CURRENT && !marked, `the transform of ${globalName} took effect`);
          if (marked) assert.ok(code.includes(MARK), "the label marker was written");
          return { contents: code, loader: "js" };
        });
      },
    }],
  });
  return readFileSync(join(dir, `${globalName}.js`), "utf8");
}

/** @type {{ older: string, higher: string, current: string }} */ let code;
/** @type {string} */ let dir;
before(async () => {
  // Built into a temporary directory, so nothing reaches the repository.
  dir = mkdtempSync(join(tmpdir(), "bundles-"));
  code = { older: await bundle(dir, "OlderCopy", CURRENT - 1, false), higher: await bundle(dir, "HigherCopy", CURRENT, true), current: await bundle(dir, "CurrentCopy", CURRENT, true) };
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** One plugin's fake host: its events, ui, data and writer, with every call recorded. @param {{ lines: Map<string, any>, reads: number }} world @param {string} plugin @param {(g: string | null) => boolean} [isHidden] */
function host(world, plugin, isHidden) {
  /** @type {Array<{ fn: (ev: any) => any, off: boolean }>} */ const handlers = [];
  /** @type {any[]} */ const dropdowns = [];
  /** @type {any[]} */ const writes = [];
  const deps = {
    plugin, workspace: "w1", isHidden,
    events: { on: (/** @type {string} */ _n, /** @type {any} */ fn) => String(handlers.push({ fn, off: false }) - 1), off: (/** @type {string} */ id) => { handlers[Number(id)].off = true; } },
    ui: {
      getActivePanel: () => ({ getElement: () => ({}) }),
      createDropdown: (/** @type {any} */ opts) => { const d = { opts, destroy() {} }; dropdowns.push(d); return d; },
    },
    data: { getLineItem: async (/** @type {string} */ g) => { world.reads++; return world.lines.get(g) ?? null; } },
    write: async (/** @type {any[]} */ ...a) => (writes.push(a), true),
  };
  return { deps, dropdowns, writes, deliver: (/** @type {any} */ ev) => Promise.all(handlers.filter((h) => !h.off).map((h) => h.fn(ev))) };
}

/** The runs a bundle's plugin recorded, copied out of the bundle's realm. @param {{ runs: string[][] }} plugin */
const ran = (plugin) => Array.from(plugin.runs, (r) => Array.from(r));

/**
 * A fresh window: the older bundle loads first and the higher one second, each export taken before the next bundle
 * loads. The context gets `performance`, which the module reads and a bare vm context lacks.
 * @param {{ olderHidden?: (g: string | null) => boolean, higherHidden?: (g: string | null) => boolean }} [o]
 */
function window(o = {}) {
  const ctx = vm.createContext({ performance });
  const world = { lines: /** @type {Map<string, any>} */ (new Map()), reads: 0 };
  vm.runInContext(code.older, ctx);
  const older = vm.runInContext("OlderCopy", ctx);
  vm.runInContext(code.higher, ctx);
  const higher = vm.runInContext("HigherCopy", ctx);
  const a = host(world, "pa", o.olderHidden);
  const b = host(world, "pb", o.higherHidden);
  const A = older.start(a.deps);
  const B = higher.start(b.deps);
  return {
    world, a, b, A, B, versions: [older.VERSION, higher.VERSION],
    registry: () => vm.runInContext("globalThis[Symbol.for('thymer.lineCommands')]", ctx),
    enter: enterOf(world),
  };
}

/** A local Enter after the line holding `text`, heard by the hosts in the given order. @param {{ lines: Map<string, any> }} world */
function enterOf(world) {
  let n = 0;
  return async (/** @type {string} */ text, /** @type {any[]} */ order, collection = "c1") => {
    const guid = `L${++n}`;
    world.lines.set(guid, { guid, type: "text", record: { guid: "r1" }, segments: [{ type: "text", text }] });
    const ev = { source: { isLocal: true }, lineItemGuid: `new${n}`, afterGuid: guid, parentGuid: null, type: "text", recordGuid: "r1", collectionGuid: collection };
    await Promise.all(order.map((h) => h.deliver(ev)));
    return guid;
  };
}

/**
 * A fresh window with the frozen bundle of tag v1.0.0 (VERSION 1) and the current code (a higher VERSION, labels marked),
 * joined in the given order. The current copy supplies the handler in either order, and a marked label shows it built the list.
 * @param {boolean} frozenFirst
 */
function frozenWindow(frozenFirst) {
  const ctx = vm.createContext({ performance });
  const world = { lines: /** @type {Map<string, any>} */ (new Map()), reads: 0 };
  const f = host(world, "pf");
  const c = host(world, "pc");
  /** @param {string} src @param {string} name @param {ReturnType<typeof host>} h */
  const join = (src, name, h) => (vm.runInContext(src, ctx), vm.runInContext(name, ctx).start(h.deps));
  /** @type {any} */ let F, C;
  if (frozenFirst) { F = join(FROZEN, "FrozenV1", f); C = join(code.current, "CurrentCopy", c); }
  else { C = join(code.current, "CurrentCopy", c); F = join(FROZEN, "FrozenV1", f); }
  return { world, f, c, F, C, registry: () => vm.runInContext("globalThis[Symbol.for('thymer.lineCommands')]", ctx), enter: enterOf(world) };
}

// Array.from: the option list is built in the vm context, and deepEqual compares prototypes across realms.
const labels = (/** @type {any} */ d) => Array.from(d.opts.options, (/** @type {any} */ x) => x.label);

test("both plugins' commands run from one registry, and a name clash returns false", async () => {
  const w = window();
  assert.equal(w.A.add("demo"), true);
  assert.equal(w.B.add("demo"), false, "the name belongs to the other plugin's bundle");
  assert.equal(w.B.add("other"), true);
  assert.equal(w.registry().copies.size, 2, "one registry holds both bundles' copies");
  const g1 = await w.enter("!demo x", [w.a, w.b]);
  const g2 = await w.enter("!other y", [w.a, w.b]);
  assert.deepEqual(ran(w.A), [["x", g1]]);
  assert.deepEqual(ran(w.B), [["y", g2]], "the refused name ran nothing in the second bundle");
});

test("a lone ! opens exactly one list holding both plugins' commands", async () => {
  const w = window();
  w.A.add("demo");
  w.B.add("other");
  await w.enter("!", [w.a, w.b]);
  const all = [...w.a.dropdowns, ...w.b.dropdowns];
  assert.equal(all.length, 1);
  assert.deepEqual(labels(all[0]).sort(), [`${MARK}!demo: does demo`, `${MARK}!other: does other`]);
});

for (const [title, pick] of /** @type {const} */ ([["higher bundle hears the Enter first", "bFirst"], ["older bundle hears the Enter first", "aFirst"]])) {
  test(`one run and one read through the higher bundle when the ${title}`, async () => {
    const w = window();
    w.A.add("demo");
    w.B.add("other");
    assert.deepEqual(w.versions, [1, 2]);
    const order = pick === "bFirst" ? [w.b, w.a] : [w.a, w.b];
    const g = await w.enter("!demo x", order);
    assert.deepEqual(ran(w.A), [["x", g]], "the command ran once");
    assert.equal(w.world.reads, 1, "one line read for both copies");
    assert.equal(w.registry().handler.version, 2, "the higher bundle supplies the handler");
    await w.enter("!", order);
    assert.equal(w.world.reads, 2, "one more read for the next Enter");
    const all = [...w.a.dropdowns, ...w.b.dropdowns];
    assert.equal(all.length, 1);
    assert.ok(labels(all[0]).every((/** @type {string} */ l) => l.startsWith(MARK)), "the higher bundle's handler built the list");
  });
}

for (const owner of /** @type {const} */ (["older", "higher"])) {
  test(`a hidden predicate from the ${owner} bundle stops the other bundle's command on that collection`, async () => {
    const hide = (/** @type {string | null} */ g) => g === "hidden";
    const w = window(owner === "older" ? { olderHidden: hide } : { higherHidden: hide });
    const plugin = owner === "older" ? w.B : w.A;
    plugin.add("demo");
    await w.enter("!demo x", [w.a, w.b], "hidden");
    assert.deepEqual(ran(plugin), [], "the hidden collection stops the command");
    const g = await w.enter("!demo y", [w.a, w.b], "c1");
    assert.deepEqual(ran(plugin), [["y", g]], "another collection still runs it");
  });
}

test("after off() of the higher bundle the other's commands still run and the list has no marker", async () => {
  const w = window();
  w.A.add("demo");
  w.B.add("other");
  w.B.lc.off();
  assert.equal(w.registry().handler.version, 1, "the older bundle supplies the handler again");
  const g = await w.enter("!demo x", [w.a, w.b]);
  assert.deepEqual(ran(w.A), [["x", g]]);
  await w.enter("!", [w.a, w.b]);
  const all = [...w.a.dropdowns, ...w.b.dropdowns];
  assert.equal(all.length, 1);
  assert.deepEqual(labels(all[0]), ["!demo: does demo"], "no marker, and the gone bundle's command is not listed");
});

// Seam 2 with real older code: the frozen bundle of tag v1.0.0 beside the current code. The current VERSION is higher, so
// its handler decides whatever the load order, and the frozen copy's commands run through that handler.
for (const frozenFirst of [true, false]) {
  const load = frozenFirst ? "frozen v1.0.0 loads first" : "current loads first";

  test(`frozen v1.0.0 and current: both plugins' commands run from one registry when ${load}`, async () => {
    const w = frozenWindow(frozenFirst);
    assert.equal(w.F.add("demo"), true);
    assert.equal(w.C.add("demo"), false, "the name belongs to the other bundle");
    assert.equal(w.C.add("other"), true);
    assert.equal(w.registry().copies.size, 2, "one registry holds both copies");
    const g1 = await w.enter("!demo x", [w.f, w.c]);
    const g2 = await w.enter("!other y", [w.f, w.c]);
    assert.deepEqual(ran(w.F), [["x", g1]]);
    assert.deepEqual(ran(w.C), [["y", g2]], "the refused name ran nothing in the second bundle");
  });

  for (const first of /** @type {const} */ (["f", "c"])) {
    test(`frozen v1.0.0 and current: one run and one read per Enter when ${load} and ${first === "f" ? "the frozen" : "the current"} host hears it first`, async () => {
      const w = frozenWindow(frozenFirst);
      w.F.add("demo");
      w.C.add("other");
      assert.equal(w.registry().handler.version, CURRENT, "the current copy supplies the handler");
      const order = first === "f" ? [w.f, w.c] : [w.c, w.f];
      const g = await w.enter("!demo x", order);
      assert.deepEqual(ran(w.F), [["x", g]], "the command ran once");
      assert.equal(w.world.reads, 1, "one line read for both copies");
      await w.enter("!", order);
      assert.equal(w.world.reads, 2, "one more read for the next Enter");
      assert.equal(await w.enter("!other z", order).then(() => ran(w.C).length), 1, "the current copy's command ran once");
    });
  }

  test(`frozen v1.0.0 and current: one list holds both plugins' commands when ${load}, built by the current handler`, async () => {
    const w = frozenWindow(frozenFirst);
    w.F.add("demo");
    w.C.add("other");
    await w.enter("!", [w.f, w.c]);
    const all = [...w.f.dropdowns, ...w.c.dropdowns];
    assert.equal(all.length, 1);
    const want = ["!demo: does demo", "!other: does other"].map((l) => MARK + l);
    assert.deepEqual(labels(all[0]).sort(), want, "the current handler marked the list, though the frozen copy owns one command");
  });
}
