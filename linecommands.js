// @ts-check
// The shared line-command protocol: a line whose whole text is "!name args",
// ended with Enter, runs the command `name`. A line holding only "!" lists every command of every
// plugin. Any Thymer plugin can bundle this module: all copies share one registry on globalThis,
// and each plugin runs only the names it registered itself. The module imports nothing, so the
// copies stay interchangeable, and it writes no line: the plugin passes the writer (`write`).
// A plugin may register the collections it keeps hidden (`isHidden`); no copy runs a command or lists on their lines.

/** The protocol version of this copy; a copy with a higher one upgrades the shared registry in place. The registry's shape only grows. */
export const VERSION = 1;

const REGISTRY = Symbol.for("thymer.lineCommands");

/** "!", "!name" or "!name args": the whole line, nothing before the "!". The name is lower case. */
const LINE = /^!(?:([a-z][a-z0-9-]*)(?: (.*))?)?$/;

/**
 * @typedef {object} Entry
 * @property {string} name
 * @property {string} description
 * @property {string} plugin the guid of the registering plugin
 * @property {(args: string, line: PluginLineItem) => unknown} run
 * @property {number} version the module version of the copy that registered it
 */
/** @typedef {{ version: number, commands: Map<string, Entry>, hidden: Map<string, (collectionGuid: string | null) => boolean> }} Registry hidden: one predicate per plugin guid */

/**
 * @param {string} text
 * @returns {{ name: string | null, args: string } | null} name null is the lone "!"; null is no command
 */
export function parse(text) {
  const m = LINE.exec(text);
  return m ? { name: m[1] ?? null, args: (m[2] ?? "").trim() } : null;
}

/** The text of a line made only of text segments; null for any other line, a link line included. @param {any} segments @returns {string | null} */
export function textOf(segments) {
  if (!Array.isArray(segments)) return null;
  let text = "";
  for (const s of segments) {
    if (s?.type !== "text") return null;
    text += String(s.text ?? "");
  }
  return text;
}

/**
 * One plugin's handle on the shared registry. `plugin` is the plugin's guid (this.getGuid()),
 * `write(lineGuid, text)` its line writer; it must resolve, never reject.
 * `isHidden(collectionGuid)` is the plugin's live rule for its hidden collections; a plugin's predicate is read at every Enter, so it stays current. `version` is a test seam.
 * @param {{ events: EventsAPI, ui: UIAPI, data: DataAPI, plugin: string, write: (lineGuid: string, text: string) => Promise<unknown>, isHidden?: (collectionGuid: string | null) => boolean, version?: number }} deps
 */
export function createLineCommands({ events, ui, data, plugin, write, isHidden, version = VERSION }) {
  const host = /** @type {any} */ (globalThis);
  /** @type {Registry} */ const reg = (host[REGISTRY] ??= { version, commands: new Map() });
  if (reg.version < version) reg.version = version;
  const hidden = (reg.hidden ??= new Map()); // the field is new to a registry made earlier: it grows in place
  if (isHidden) hidden.set(plugin, isHidden);
  /** The entries this copy made: it runs only these. @type {Map<string, Entry>} */ const mine = new Map();
  /** @type {PluginDropdown | null} */ let dropdown = null;

  const closeList = () => {
    dropdown?.destroy();
    dropdown = null;
  };

  /** The plugin that lists at "!" plus Enter, derived now from the entries: highest version, then registration order. No state, so no handover when it unloads. */
  const lister = () => {
    /** @type {Entry | null} */ let best = null;
    for (const e of reg.commands.values()) if (!best || e.version > best.version) best = e;
    return best?.plugin;
  };

  /** @param {PluginLineItem} line */
  const openList = (line) => {
    const attachedTo = ui.getActivePanel()?.getElement();
    if (!attachedTo) return;
    closeList();
    dropdown = ui.createDropdown({
      attachedTo,
      options: [...reg.commands.values()].map((e) => ({ label: `!${e.name}: ${e.description}`, onSelected: () => { closeList(); void write(line.guid, `!${e.name}`); } })),
    });
  };

  // A local created event is the Enter: the new line sits after the command line (afterGuid), or under it when the command
  // line has open children (parentGuid, afterGuid null). The line is read fresh, so a pause while typing never fires, and a line
  // that already ran reads as its link and never runs twice.
  const id = events.on("lineitem.created", async (/** @type {any} */ ev) => {
    if (!ev.source.isLocal) return;
    const guid = ev.afterGuid ?? ev.parentGuid;
    if (!guid) return;
    try {
      for (const f of hidden.values()) if (f(ev.collectionGuid ?? null)) return; // before the read: a plugin's own lines never run a command
      const line = await data.getLineItem(guid);
      const text = textOf(line?.segments);
      const cmd = line && text !== null ? parse(text) : null;
      if (!line || !cmd) return;
      if (cmd.name === null) {
        if (lister() === plugin) openList(line);
        return;
      }
      const entry = reg.commands.get(cmd.name);
      if (entry && entry === mine.get(cmd.name)) await entry.run(cmd.args, line);
    } catch { /* shortcut: a read that rejects ends this Enter's check; the module has no status channel, a command reports its own errors */ }
  }, { collection: "*" });

  return {
    /**
     * @param {{ name: string, description: string, run: Entry["run"] }} cmd
     * @returns {false | (() => void)} false when another plugin holds the name; the same plugin registering again replaces its entry
     */
    register({ name, description, run }) {
      const held = reg.commands.get(name);
      if (held && held.plugin !== plugin) return false;
      const entry = { name, description, plugin, run, version };
      reg.commands.set(name, entry);
      mine.set(name, entry);
      return () => {
        if (reg.commands.get(name) === entry) reg.commands.delete(name);
        if (mine.get(name) === entry) mine.delete(name);
      };
    },
    /** True for a line text of a registered name (any plugin's), alone or followed by a space and args: Paste leaves such a line alone. @param {string} text */
    claims(text) {
      const cmd = parse(text);
      return Boolean(cmd?.name && reg.commands.has(cmd.name));
    },
    /** Removes this copy's entries and its listener; another plugin's entries stay. */
    off() {
      for (const [name, e] of mine) if (reg.commands.get(name) === e) reg.commands.delete(name);
      mine.clear();
      if (hidden.get(plugin) === isHidden) hidden.delete(plugin);
      events.off(id);
      closeList();
    },
  };
}
