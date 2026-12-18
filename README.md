# thymer-line-commands

The shared line-command protocol for Thymer plugins.

A line whose whole text is `!name args`, ended with Enter, runs the command `name`.
Any Thymer plugin can bundle this module. The module imports nothing and writes no line.
The plugin passes the writer function itself.

## Rules

- All copies of the module share one registry on `globalThis`, under `Symbol.for("thymer.lineCommands")`. Every plugin that bundles the module therefore shares one namespace.
- A plugin runs only the names it registered. A name that another plugin holds is refused. The plugin should show one status line.
- A line that holds only `!`, ended with Enter, lists every command of every plugin in a dropdown. The plugin with the highest module version lists them.
- A command fires on the local `lineitem.created` event of the Enter. The module reads the line fresh. A pause while typing never fires. A line that already ran reads as its link and never runs twice. `claims(text)` lets a paste handler leave such a line alone.
- A plugin may pass `isHidden(collectionGuid)`. The registry keeps one predicate per plugin, and `off` removes it. Every copy skips a created event whose collection any registered predicate claims. It does this before it reads the line. A line a plugin writes into its own hidden records therefore never runs a command and never opens the list.
- The registry shape only grows. A copy with a higher `VERSION` upgrades the shared registry in place.

## Use

Add the dependency to `package.json`:

```json
"thymer-line-commands": "github:davdittrich/thymer-line-commands#v1.0.0"
```

Then import it and bundle it into the plugin at build time:

```js
import { createLineCommands, parse, textOf } from "thymer-line-commands";
```

- `parse(text)` returns `{ name, args }` for a command line, or `null`.
- `textOf(segments)` returns the text of a line made only of text segments, or `null`.
- `createLineCommands({ events, ui, data, plugin, write, isHidden })` returns the plugin's handle on the shared registry. `plugin` is the plugin guid. `write(lineGuid, text)` is the plugin's line writer. It must resolve and never reject.

## Test

```sh
npm test
```

The package has no dependencies.

## License

MIT
