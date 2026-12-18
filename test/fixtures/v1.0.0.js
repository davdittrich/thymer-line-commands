// Frozen esbuild bundle of tag v1.0.0 (global FrozenV1). Never edit and never rebuild; a later tag adds its own test/fixtures/<tag>.js.
var FrozenV1 = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // <stdin>
  var stdin_exports = {};
  __export(stdin_exports, {
    VERSION: () => VERSION,
    start: () => start
  });

  // ../../../../tmp/claude-1000/r6-fx-scratch/v1.0.0-module.js
  var VERSION = 1;
  var registry = () => (
    /** @type {Registry} */
    /** @type {any} */
    globalThis[/* @__PURE__ */ Symbol.for("thymer.lineCommands")]
  );
  var LINE = /^!(?:([a-z][a-z0-9-]*)(?: (.*))?)?$/;
  var NAME = /^[a-z][a-z0-9-]*$/;
  var NOT_TYPED = /* @__PURE__ */ new Set(["transclusion", "ref", "query", "image", "file", "media", "artifact", "table", "table-row", "table-cell", "app", "gplugin", "document", "error"]);
  var CLAIM_MS = 1e4;
  function parse(segments) {
    if (!Array.isArray(segments)) return null;
    let text = "";
    for (const s of segments) {
      if (s?.type !== "text") return null;
      text += String(s.text ?? "");
    }
    const m = LINE.exec(text);
    return m ? { name: m[1] ?? null, args: (m[2] ?? "").trim() } : null;
  }
  var live = (reg, c, asker) => Boolean(c && !c.gone && reg.copies.get(c.plugin) === c && c.workspace === asker.workspace);
  function prune(claimed, now) {
    for (const [guid, end] of claimed) {
      if (end === Infinity) continue;
      if (now - end > CLAIM_MS) claimed.delete(guid);
      else break;
    }
  }
  async function handle(ev, copy) {
    const reg = registry();
    const guid = ev.lineItemGuid;
    if (!ev.source?.isLocal || !guid || !live(reg, copy, copy)) return;
    const e = (
      /** @type {any} */
      ev
    );
    if (e.type != null && NOT_TYPED.has(e.type)) return;
    prune(reg.claimed, performance.now());
    if (reg.claimed.has(guid)) return;
    reg.claimed.set(guid, Infinity);
    try {
      const at = e.afterGuid ?? e.parentGuid;
      if (!at) return;
      for (const c of reg.copies.values()) {
        if (!c.isHidden || !live(reg, c, copy)) continue;
        try {
          if (c.isHidden(ev.collectionGuid ?? null)) return;
        } catch {
        }
      }
      const line = await copy.data.getLineItem(at);
      await reg.handler?.act(
        ev,
        /** @type {PluginLineItem} */
        line,
        copy
      );
    } finally {
      reg.claimed.set(guid, performance.now());
    }
  }
  function closeList(reg) {
    const list = reg.list;
    reg.list = null;
    try {
      list?.dropdown.destroy();
    } catch {
    }
  }
  function pick(list, cmd, snap) {
    const reg = registry();
    if (reg.list !== list) return Promise.resolve();
    closeList(reg);
    return Promise.resolve().then(async () => {
      const copy = cmd.copy;
      const fresh = copy && await copy.data.getLineItem(snap.guid);
      if (!copy || !fresh || fresh.record?.guid !== snap.recordGuid) return;
      if (reg.commands.get(cmd.name)?.copy !== copy || !live(reg, copy, list.copy)) return;
      await copy.write(snap.guid, `!${cmd.name}`, snap.segments);
    }).catch(() => {
    });
  }
  function openList(reg, line, copy) {
    const commands = [...reg.commands.values()].filter((c) => live(reg, c.copy, copy));
    const owner = live(reg, copy, copy) ? copy : reg.copies.get(copy.plugin);
    if (!commands.length || !owner || !live(reg, owner, copy)) return;
    const attachedTo = owner.ui.getActivePanel()?.getElement();
    if (!attachedTo) return;
    closeList(reg);
    const snap = { guid: line.guid, recordGuid: line.record?.guid, segments: line.segments };
    const list = { dropdown: (
      /** @type {any} */
      null
    ), copy: owner };
    list.dropdown = owner.ui.createDropdown({
      attachedTo,
      options: commands.map((c) => ({ label: `!${c.name}: ${c.description}`, onSelected: () => pick(list, c, snap) }))
    });
    reg.list = list;
  }
  async function act(ev, line, copy) {
    const reg = registry();
    if (!line) return;
    if (ev.recordGuid && line.record?.guid !== ev.recordGuid) return;
    const cmd = parse(line.segments);
    if (!cmd) return;
    if (!cmd.name) {
      openList(reg, line, copy);
      return;
    }
    const c = reg.commands.get(cmd.name);
    if (c && live(reg, c.copy, copy)) await c.run(cmd.args, line);
  }
  function claims(segments, copy) {
    const reg = registry();
    const cmd = parse(segments);
    return Boolean(cmd?.name && live(reg, reg.commands.get(cmd.name)?.copy, copy));
  }
  function register(copy, cmd) {
    const reg = registry();
    if (!live(reg, copy, copy)) return false;
    const { name, description, run } = cmd ?? {};
    if (typeof name !== "string" || !NAME.test(name) || typeof run !== "function") return false;
    const held = reg.commands.get(name)?.copy;
    if (held && held.plugin !== copy.plugin && live(reg, held, copy)) return false;
    reg.commands.set(name, { name, description, run, copy });
    return true;
  }
  function leave(copy) {
    const reg = registry();
    for (const [name, c] of reg.commands) if (c.copy === copy) reg.commands.delete(name);
    if (reg.list?.copy === copy) closeList(reg);
  }
  function createLineCommands({ events, ui, data, plugin, workspace, write, isHidden }) {
    const HANDLER = { version: VERSION, handle, act, claims, register, leave };
    const me = { plugin, workspace, data, ui, write, isHidden, handler: HANDLER, gone: false, off };
    let id = events.on("lineitem.created", async (ev) => {
      try {
        await reg.handler?.handle(ev, me);
      } catch {
      }
    }, { collection: "*" });
    const g = (
      /** @type {any} */
      globalThis
    );
    const reg = g[/* @__PURE__ */ Symbol.for("thymer.lineCommands")] ??= {};
    reg.commands ??= /* @__PURE__ */ new Map();
    reg.copies ??= /* @__PURE__ */ new Map();
    reg.claimed ??= /* @__PURE__ */ new Map();
    reg.handler ??= null;
    reg.list ??= null;
    function elect() {
      let best = null;
      for (const c of reg.copies.values())
        if (c.workspace === workspace && (!best || c.handler.version >= best.version)) best = c.handler;
      reg.handler = best;
    }
    function off() {
      me.gone = true;
      if (id !== null) try {
        events.off(id);
        id = null;
      } catch {
      }
      try {
        reg.handler?.leave(me);
      } catch {
      }
      if (reg.copies.get(plugin) === me) reg.copies.delete(plugin);
      elect();
    }
    const prev = reg.copies.get(plugin);
    if (prev) try {
      prev.off();
    } catch {
    }
    reg.copies.delete(plugin);
    reg.copies.set(plugin, me);
    elect();
    return {
      register(cmd) {
        try {
          return !me.gone && reg.handler?.register(me, cmd) === true;
        } catch {
          return false;
        }
      },
      claimsLine(segments) {
        try {
          return !me.gone && reg.handler?.claims(segments, me) === true;
        } catch {
          return false;
        }
      },
      off
    };
  }

  // <stdin>
  function start(deps) {
    const runs = [];
    const lc = createLineCommands(deps);
    return { lc, runs, add: (name) => lc.register({ name, description: `does ${name}`, run: (args, line) => {
      runs.push([args, line.guid]);
    } }) };
  }
  return __toCommonJS(stdin_exports);
})();
