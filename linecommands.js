// @ts-check
// The shared line-command protocol: a line whose whole text is "!name args", ended with Enter, runs the
// command `name`. Any Thymer plugin can bundle this module. All copies in a window share one registry on
// globalThis, and the registry holds one handler: the code of the newest copy. Each copy keeps only a small
// frozen part (join, election, departure and three guarded calls into the handler), so every rule of an
// Enter, a registration, a departure and a claim check comes from the newest code in the window.
// The module imports nothing, so every copy stays interchangeable, and it writes no line itself.

/** The protocol version of this copy; the highest version in a workspace supplies the handler. */
export const VERSION = 2;

/** @typedef {{ plugin: string, workspace: string, data: DataAPI, ui: UIAPI,
 *   write: (lineGuid: string, text: string, expected?: PluginLineItemSegment[]) => Promise<unknown>,
 *   isHidden?: (collectionGuid: string | null) => boolean,
 *   handler: Handler, gone: boolean, off: () => void }} Copy */
/** @typedef {{ name: string, description: string,
 *   run: (args: string, line: PluginLineItem) => unknown,
 *   copy?: Copy }} Command */   // copy is absent on a command from a registry made before copy records existed
/** @typedef {{ version: number,
 *   handle: (ev: PluginEventLineItem, copy: Copy) => Promise<void>,
 *   act: (ev: PluginEventLineItem, line: PluginLineItem, copy: Copy) => Promise<void>,
 *   claims: (segments: PluginLineItemSegment[], copy: Copy) => boolean,
 *   register: (copy: Copy, cmd: { name: string, description: string, run: Command["run"] }) => boolean,
 *   leave: (copy: Copy) => void }} Handler */
/** @typedef {{
 *   commands: Map<string, Command>,
 *   copies: Map<string, Copy>,
 *   handler: Handler | null,
 *   claimed: Map<string, number>,
 *   list: { dropdown: PluginDropdown, copy: Copy } | null }} Registry */
/** @typedef {{ guid: string, recordGuid: string | undefined, segments: PluginLineItemSegment[] }} Snapshot
 *   The line a list opened on, as it read: a pick re-reads the line and writes against these segments. */

/** The handler's methods take all state from their arguments and this registry, never from the copy that installed them. */
const registry = () => /** @type {Registry} */ (/** @type {any} */ (globalThis)[Symbol.for("thymer.lineCommands")]);

/** "!", "!name" or "!name args": the whole line, nothing before the "!". */
const LINE = /^!(?:([a-z][a-z0-9-]*)(?: (.*))?)?$/;
const NAME = /^[a-z][a-z0-9-]*$/;
/** Line types a key press never makes: plugin code creates them, for example an embed next to a command line. */
const NOT_TYPED = new Set(["transclusion", "ref", "query", "image", "file", "media", "artifact", "table", "table-row", "table-cell", "app", "gplugin", "document", "error"]);
/** An ended claim lives at least this long, so a copy that hears the Enter late skips it. */
const CLAIM_MS = 10_000;

/**
 * The one parse rule of Enter and claims: only plain-text segments, joined to "!name args"; null is no command, name null the lone "!".
 * @param {any} segments @returns {{ name: string | null, args: string } | null}
 */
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

/** A record counts for the asker only while it is not gone, is still its plugin's record and shares the asker's workspace. @param {Registry} reg @param {Copy | undefined} c @param {Copy} asker */
const live = (reg, c, asker) => Boolean(c && !c.gone && reg.copies.get(c.plugin) === c && c.workspace === asker.workspace);

/** @param {Map<string, number>} claimed @param {number} now */
function prune(claimed, now) {
  // Oldest first; in-flight entries stay, and the walk stops at the first ended entry within the bound.
  for (const [guid, end] of claimed) {
    if (end === Infinity) continue;
    if (now - end > CLAIM_MS) claimed.delete(guid);
    else break;
  }
}

/** @type {Handler["handle"]} */
async function handle(ev, copy) {
  const reg = registry();
  const guid = ev.lineItemGuid;
  if (!ev.source?.isLocal || !guid || !live(reg, copy, copy)) return;
  const e = /** @type {any} */ (ev);
  if (e.type != null && NOT_TYPED.has(e.type)) return;
  // Claim before the first await: in the window's one thread, two copies can never both take one Enter.
  prune(reg.claimed, performance.now());
  if (reg.claimed.has(guid)) return;
  reg.claimed.set(guid, Infinity);
  try {
    const at = e.afterGuid ?? e.parentGuid;
    if (!at) return;
    for (const c of reg.copies.values()) {
      if (!c.isHidden || !live(reg, c, copy)) continue;
      try { if (c.isHidden(ev.collectionGuid ?? null)) return; } catch { /* a throwing predicate fails open: failing closed would stop every command in the window */ }
    }
    const line = await copy.data.getLineItem(at);
    await reg.handler?.act(ev, /** @type {PluginLineItem} */ (line), copy);
  } finally {
    reg.claimed.set(guid, performance.now());
  }
}

/** Closes the open list. A dropdown that fails to close is the host's: the list is gone either way. @param {Registry} reg */
function closeList(reg) {
  const list = reg.list;
  reg.list = null;
  try { list?.dropdown.destroy(); } catch { /* the list is gone either way */ }
}

/**
 * A pick acts only while its list is the open one, and closes it first. It re-reads the line through the picked
 * command's own copy and writes through that copy's writer with the segments the list kept as `expected`, so a writer
 * that honours `expected` refuses a line edited since the list opened. The whole pick runs in one promise chain, so a
 * writer that throws or rejects ends it quietly: the module has no status channel, and a command reports its own errors.
 * It reads the copy record as plain data; the rules stay in the handler so a newer release can fix them.
 * @param {NonNullable<Registry["list"]>} list @param {Command} cmd @param {Snapshot} snap
 */
function pick(list, cmd, snap) {
  const reg = registry();
  if (reg.list !== list) return Promise.resolve();
  closeList(reg);
  return Promise.resolve().then(async () => {
    const copy = cmd.copy;
    const fresh = copy && await copy.data.getLineItem(snap.guid);
    if (!copy || !fresh || fresh.record?.guid !== snap.recordGuid) return;
    // Checked after the read: the command or its plugin can leave while the line is read.
    if (reg.commands.get(cmd.name)?.copy !== copy || !live(reg, copy, list.copy)) return;
    await copy.write(snap.guid, `!${cmd.name}`, snap.segments);
  }).catch(() => {});
}

/**
 * A lone "!" opens a list of every live command and closes the open one. It opens through the ui of the asking copy
 * while that record is live, else through its plugin's current record; with neither, no live command or no panel
 * element, nothing opens and the open list stays.
 * @param {Registry} reg @param {PluginLineItem} line @param {Copy} copy
 */
function openList(reg, line, copy) {
  const commands = [...reg.commands.values()].filter((c) => live(reg, c.copy, copy));
  const owner = live(reg, copy, copy) ? copy : reg.copies.get(copy.plugin);
  if (!commands.length || !owner || !live(reg, owner, copy)) return;
  const attachedTo = owner.ui.getActivePanel()?.getElement();
  if (!attachedTo) return;
  closeList(reg);
  // A deep copy: Thymer may edit the line's segments in place, and a shared reference would make a pick's `expected` follow the edit.
  /** @type {Snapshot} */ const snap = { guid: line.guid, recordGuid: line.record?.guid, segments: JSON.parse(JSON.stringify(line.segments)) };
  /** @type {Registry["list"]} */ const list = { dropdown: /** @type {any} */ (null), copy: owner };
  list.dropdown = owner.ui.createDropdown({
    attachedTo,
    options: commands.map((c) => ({ label: `!${c.name}: ${c.description}`, onSelected: () => pick(list, c, snap) })),
  });
  reg.list = list;
}

/** @type {Handler["act"]} */
async function act(ev, line, copy) {
  const reg = registry();
  if (!line) return;
  if (ev.recordGuid && line.record?.guid !== ev.recordGuid) return; // moved into another record during the read
  const cmd = parse(line.segments);
  if (!cmd) return;
  if (!cmd.name) { openList(reg, line, copy); return; }
  const c = reg.commands.get(cmd.name);
  if (c && live(reg, c.copy, copy)) await c.run(cmd.args, line);
}

/** @type {Handler["claims"]} */
function claims(segments, copy) {
  const reg = registry();
  const cmd = parse(segments);
  return Boolean(cmd?.name && live(reg, reg.commands.get(cmd.name)?.copy, copy));
}

/** @type {Handler["register"]} */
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

/** @type {Handler["leave"]} */
function leave(copy) {
  const reg = registry();
  for (const [name, c] of reg.commands) if (c.copy === copy) reg.commands.delete(name);
  if (reg.list?.copy === copy) closeList(reg);
}

/**
 * One plugin's copy of the protocol. `plugin` is the plugin's guid, `workspace` its workspace guid,
 * `write(lineGuid, text, expected)` its line writer, `isHidden(collectionGuid)` its rule for the collections it keeps hidden.
 * @param {{ events: EventsAPI, ui: UIAPI, data: DataAPI, plugin: string, workspace: string,
 *   write: Copy["write"], isHidden?: Copy["isHidden"] }} deps
 * @returns {{ register: (cmd: { name: string, description: string, run: Command["run"] }) => boolean,
 *   claimsLine: (segments: PluginLineItemSegment[]) => boolean, off: () => void }}
 */
export function createLineCommands({ events, ui, data, plugin, workspace, write, isHidden }) {
  /** @type {Handler} */ const HANDLER = { version: VERSION, handle, act, claims, register, leave };
  // Frozen at version 1: every copy of every version runs exactly this code; it may only gain fields.
  /** @type {Copy} */ const me = { plugin, workspace, data, ui, write, isHidden, handler: HANDLER, gone: false, off };
  /** @type {string | null} */ let id = events.on("lineitem.created", async (ev) => {
    try { await reg.handler?.handle(ev, me); } catch {}
  }, { collection: "*" });
  const g = /** @type {any} */ (globalThis);
  /** @type {Registry} */ const reg = (g[Symbol.for("thymer.lineCommands")] ??= {});
  reg.commands ??= new Map(); reg.copies ??= new Map(); reg.claimed ??= new Map();
  reg.handler ??= null; reg.list ??= null;
  function elect() {
    /** @type {Handler | null} */ let best = null;
    for (const c of reg.copies.values())
      if (c.workspace === workspace && (!best || c.handler.version >= best.version)) best = c.handler;
    reg.handler = best;
  }
  function off() {
    me.gone = true;
    if (id !== null) try { events.off(id); id = null; } catch {}
    try { reg.handler?.leave(me); } catch {}
    if (reg.copies.get(plugin) === me) reg.copies.delete(plugin);
    elect();
  }
  const prev = reg.copies.get(plugin);
  if (prev) try { prev.off(); } catch {}
  reg.copies.delete(plugin); reg.copies.set(plugin, me);
  elect();
  return {
    register(cmd) { try { return !me.gone && reg.handler?.register(me, cmd) === true; } catch { return false; } },
    claimsLine(segments) { try { return !me.gone && reg.handler?.claims(segments, me) === true; } catch { return false; } },
    off,
  };
}
