# thymer-line-commands

The shared line-command protocol for Thymer plugins.

A line whose whole text is `!name` or `!name args` is a line command. It runs when the user presses Enter at its end. Any Thymer plugin can bundle this module, and all bundled copies in one window share one registry. The module imports nothing and has no runtime dependency. It writes no line itself: each plugin passes its own writer.

The package is source, not a runtime plugin. Each plugin's esbuild bundle includes exactly one copy.

## Install

Add the package to `devDependencies`, pinned by tag:

```json
"thymer-line-commands": "git+https://github.com/davdittrich/thymer-line-commands.git#v1.0.2"
```

Commit the lockfile. Install with `npm ci`, so the commit sha in the lockfile wins over the tag. Tags never move. The explicit HTTPS form keeps the lockfile on HTTPS; the `github:` shorthand may resolve to SSH.

npm 12 refuses Git dependencies by default and fails with `EALLOWGIT`. Commit a project `.npmrc` with this line:

```ini
allow-git=root
```

It allows only the Git dependencies that the consumer's own `package.json` names. Never use `allow-git=all`, and do not pass a flag per install: `npm ci` in CI would fail.

Move the pin to a new tag with this command, then commit `package.json` and the lockfile:

```bash
npm uninstall thymer-line-commands && npm install --save-dev "git+https://github.com/davdittrich/thymer-line-commands.git#<tag>"
```

Without the uninstall, npm 12 stops with `EALLOWGIT`: the old lockfile entry makes it treat the new commit as a dependency that is not a root one.

Try an unreleased change with `npm install ../thymer-line-commands` in a consumer. Never commit that install. Try it with no other copy loaded in the window: it shares `VERSION` with the released copies, so the load order would pick the handler.

## Interface

```js
import { createLineCommands, VERSION } from "thymer-line-commands";

const lc = createLineCommands({ events, ui, data, plugin, workspace, write, isHidden });
lc.register({ name, description, run }); // true or false
lc.claimsLine(segments);                 // true or false
lc.off();
```

- `events`, `ui` and `data` are the plugin's SDK objects.
- `plugin` is the plugin guid. `workspace` is the workspace guid (`getWorkspaceGuid()`). A plugin guid is unique only within one workspace.
- `write(lineGuid, text, expected)` is the plugin's writer. See "The `write` rules".
- `isHidden(collectionGuid)` is optional. See the protocol rules.
- `register({ name, description, run })` adds a command. It returns `true` or `false`. It returns `false` when the name is outside the grammar, when `run` is not a function, or when a live copy of another plugin holds the name. A plugin that registers a name it already holds replaces its own command.
- `claimsLine(segments)` returns `true` when a line reads as `!name` or `!name args` for a registered, live command. It returns `false` for a lone `!` and for every other line. A paste handler uses it to leave such a line alone.
- `off()` stops the listener and removes this copy's commands and open list. Another plugin's commands stay. It may run again.
- `VERSION` is the module version. It is 2 in `v1.0.1` and `v1.0.2`. The newest copy supplies the shared handler.

## Protocol rules

- Line grammar: the line must hold only plain text segments. The joined text must read `!name` or `!name args`. The name matches `[a-z][a-z0-9-]*`. A text segment followed by a link is no command.
- A lone `!` plus Enter opens one command list and closes the list that is open. The list holds every command of every live copy. With no live command, or with no panel element to anchor it, no list opens and the open one stays. A pick writes `!name` into the line.
- A command runs on Enter only. A pause while typing never runs it.
- Only local edits count. An event from another user or device runs nothing.
- Lines that no key press creates (embeds, transclusions, tables, images and similar) run nothing.
- Hidden predicates fail open. A plugin may pass `isHidden(collectionGuid)`. When any live predicate answers "hidden" for the collection of a created line, no command runs and no list opens on it. A predicate that throws counts as "not hidden".
- One run per Enter across copies. The registry holds a claim for each Enter, so a second copy that hears the same Enter skips it. A claim lasts while the command runs and at least 10 seconds after.
- The newest copy's handler decides. Every Enter goes through the handler of the highest `VERSION`, whichever plugin registered the command.
- A command runs only while its copy is live. A plugin that unloads without `off()` stays live until it reloads, the window reloads or the workspace changes.

## The `run` rules

`run(args, line)` is the command's action.

- It should change its command line. Its job is usually to replace the line with its result.
- A line left unchanged runs again on the next Enter. A command may want this for a retry, for example after bad arguments or a refused write.
- It should return at once after its plugin unloaded. The registry cannot tell that a plugin has unloaded.
- The module swallows a rejection. The command reports its own errors.

## The `write` rules

`write(lineGuid, text, expected)` is the plugin's writer. It refuses the lines the plugin must not touch.

- It should resolve. It answers `true` or `false`, or any value, and never needs to reject.
- It should refuse when `expected` is given and the line's segments differ from `expected`. A pick passes the segments the list kept. The line then changes only if the user left it alone while the list was open.
- A pick writes `!name` with no trailing space, through the writer of the plugin that registered the picked command.
- The module catches a rejection or a throw as a backstop. The plugin's own catch is only for its status message.

## Terms

- **Line command**: a note line whose whole text is `!name` or `!name args`, run when the user presses Enter at its end.
- **Command line**: the note line that holds a line command or a lone `!`.
- **Command**: a name, a description and an action that one plugin registered under that name.
- **Command list**: the one dropdown a lone `!` opens, holding every command of every plugin in the window.
- **Pick**: the user's choice of a command in the command list, which writes `!name` into the command line.
- **Writer**: a plugin's own way to write text into a line, which refuses the lines that plugin must not touch.
- **Copy**: one plugin's bundled instance of the module, running in a window.
- **Registry**: the one shared record per window that every copy joins, under `Symbol.for("thymer.lineCommands")` on `globalThis`.
- **Handler**: the shared code, supplied by the newest copy, that decides what every Enter does.
- **Claim**: the mark that one Enter has been handled, so that copies hearing it later skip it.
- **Live copy**: a copy that has not left, is still its plugin's copy in the registry, and belongs to the asking copy's workspace.
- **Hidden predicate**: a plugin's answer to whether a collection holds its hidden records, on whose lines no command runs and no list opens.

## Type checking

The package ships no type declaration file. Each consumer type-checks it with its own SDK types. Set `maxNodeModuleJsDepth` to `1` in the consumer's `jsconfig.json` (or `tsconfig.json`). With `0`, strict `tsc` rejects the bare import. With `1`, it types the call and flags a wrong argument.

The package must type-check against the consumer's SDK types, and the consumer's `npm run check` proves it. Depth `1` also makes `tsc` read the JavaScript of every untyped package. A symlinked development install may resolve the module outside `node_modules` and bring it under the consumer's full strict check. That install is never committed.

## Versions

`VERSION` goes up by one in every release that changes the module's code. A change to the meaning of a registry field is a breaking change and needs a new registry key. The first release is `v1.0.0` with `VERSION` 1. Parts frozen at version 1 may only gain fields.

`v1.0.1` has `VERSION` 2. When a list opens, it copies the line's segments. A pick passes that copy as `expected`, so a later edit of the line cannot change it. `v1.0.0` keeps the segments by reference. The handler of the newest copy builds the list. The fix is live only while a copy with `VERSION` 2 or higher is in the window.

`v1.0.2` changes the README only: it adds the command that moves the pin. The module code equals `v1.0.1`, so `VERSION` stays 2 and a consumer need not move its pin.

## Test

```sh
npm test
```

## License

MIT
