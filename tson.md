# TSON Core — Implementation Spec (v2)

## Goals

Build `tson-core.ts`: a TypeScript module that lets you treat a `.tson.ts` file like a JSON object — read it, mutate it, save it — while the file on disk stays a normal, human-editable TypeScript module that can hold JSX.

Two audiences must be able to edit the same file losslessly:

1. **Humans**, opening the file in an editor and changing the object literal directly.
2. **Scripts** (including LLM-driven tool calls), via this library.

A round-trip (human edit → library read → library write → human read) must preserve comments, key order, and untouched formatting.

## Project integration

`.tson.ts` / `.tson.tsx` files are **regular TypeScript modules**. In a Vue / Vite / Next / any TS project, they are imported and bundled like any other TS file — typically from a `src/data/` folder:

```ts
// src/components/Home.vue (or .tsx)
import data from '@/data/home.tson.tsx'
// data.title, data.hero, ... are the values directly
```

The library is not part of that runtime path. There is no Vite plugin, no compiler hook. The library is a **tooling layer** used by:

- One-off scripts that mutate data files (CMS-style edits, batch updates, translations).
- LLM tool-call scripts that fill in extracted content.
- Admin UIs / build steps that need to programmatically edit content.

Files can freely import anything they need — types, interfaces, components, helpers — and the user's own types drive intellisense:

```ts
import type { Tson } from 'tson-core'
import type { BlogPost } from '@/types'
import HeroBanner from '@/components/HeroBanner.vue'

export default {
  title: "My Blog",
  hero: <HeroBanner variant="large" />,
  posts: [/* ... */],
} satisfies BlogPost & Tson
```

The user's `BlogPost` gives domain intellisense; `Tson` enforces the structural rules the library can handle. They compose via `&`.

## Non-goals (v1)

- **Non-constant computed property keys.** `{ [someVar]: ... }` is not supported. **Constant-evaluable computed keys are supported** — see "Computed keys" below.
- **Browser/runtime use.** The library reads and writes files via Node's `fs`. It's Node-only. The `.tson.ts` file itself is of course importable from any environment as a normal TS module — that's the runtime story.
- **Build-time integration.** No bundler plugins. Users' bundlers handle `.tson.ts` files because they're already valid TS.
- **Concurrent writes to the same file from multiple processes.** Caller serializes.

---

## What is a `.tson.ts` file

A valid TypeScript module whose default export is an object literal. The file may contain anything else a normal TS file can — imports, type declarations, helper consts, etc. The object literal can be nested.

```ts
import type { Tson } from 'tson-core'
import type { Lang, Page } from '@/enums'
import HeroBanner from '@/components/HeroBanner.vue'

type Site = {
  [L in Lang]: {
    [P in Page]: { title: string; hero: JSX.Element; tags: string[] }
  }
}

export default {
  lt: {
    home:  { title: "Sveiki",  hero: <HeroBanner variant="large" />, tags: ["pradžia"] },
    about: { title: "Apie",    hero: <h1>Apie mus</h1>,              tags: ["info"] },
  },
  en: {
    home:  { title: "Hello",   hero: <HeroBanner variant="large" />, tags: ["home"] },
    about: { title: "About",   hero: <h1>About us</h1>,              tags: ["info"] },
  },
} satisfies Site & Tson
```

### File rules (enforced by `tson-core`)

1. Filename ends in `.tson.ts` or `.tson.tsx`.
2. The file has a default export.
3. The default export is an **object literal expression** (not a variable reference, not a function call). The `satisfies` clause is allowed and ignored by the library.
4. Property names must be **identifiers** (`title`), **string literals** (`"title"`, `'title'`), or **constant-evaluable computed names** (e.g. `[Lang.LT]` where `Lang.LT` resolves to a string/number constant via the TS type checker). Non-constant computed names (`[someVar]`, `[`prefix-${x}`]`) are rejected with `TsonInvalidFileError`.
5. Each property of an object literal is either a **`PropertyAssignment`** (`key: value`) or a **`ShorthandPropertyAssignment`** (`key,`). `SpreadAssignment`, methods, getters, and setters are not allowed.
6. Each property value may be **any TS expression** — primitive literal, JSX element, array literal, **nested object literal**, identifier, member access, call expression, template string, etc. The library only structurally edits primitive literals, object literals, and array literals; everything else round-trips as source text.

Violations of rules 1–3 throw `TsonInvalidFileError` at load time. Violations of 4 or 5 throw at access of the offending key (the rest of the file stays usable). Anything outside the default export object — imports, types, helpers, comments — is preserved untouched and never inspected.

### Computed keys

`{ [Lang.LT]: { ... } }` is supported when the computed expression resolves to a string or number **constant** at compile time. The library uses TypeScript's type checker (`getConstantValue`) to evaluate it. This works for:

- Enum members with string/number initializers: `[Lang.LT]`, `[Status.Active]`.
- String literals wrapped in brackets: `["lt"]` (equivalent to `lt:`).

It does not work for: dynamic variables, function calls, template strings with substitutions, or anything else the checker cannot fold to a constant. Those throw `TsonInvalidFileError` at load.

**Caveats:**

- **Reads, mutations, and deletes use the resolved key.** `data.lt` finds `[Lang.LT]: ...`, `data.lt.home.title = "X"` mutates only the initializer; the `[Lang.LT]:` key syntax on disk is preserved untouched.
- **New keys are written as plain identifier or string-literal keys.** Assigning `data.fr = { ... }` writes `fr: { ... }`, not `[Lang.FR]: { ... }`. The library cannot infer which enum member maps back to a runtime string. Convert by hand if you want the enum form.

---

## The `Tson` type

```ts
export type TsonPrimitive = string | number | boolean
export type TsonExpr = JSX.Element | unknown
export type TsonValue =
  | TsonPrimitive
  | TsonExpr
  | TsonValue[]
  | { [key: string]: TsonValue }
export type Tson = { [key: string]: TsonValue }
```

`Tson` exists for the `satisfies` clause in user files. Two recommended patterns:

```ts
// Just the structural rules:
export default { /* ... */ } satisfies Tson

// Combined with a user shape (recommended for real projects):
export default { /* ... */ } satisfies BlogPost & Tson
```

The intersection gives users (a) domain-specific intellisense from their own type, plus (b) the structural constraints `Tson` enforces. The library itself only relies on the file format rules above; the `satisfies` clause is for the editor experience and is otherwise ignored.

`Tson` is intentionally permissive (broad value type, no key constraints). It does not need to be airtight at the type level — runtime validation catches the rest.

---

## The library API

```ts
import { tson, Raw } from 'tson-core'

const data = tson('./site.tson.tsx')

// reads — chain into nested object literals like plain JS
data.lt.home.title          // "Sveiki"            (JS string)
data.lt.home.hero           // '<HeroBanner variant="large" />'   (raw source)
data.lt.home.tags.length    // 1
data.lt.home.tags[0]        // "pradžia"

// writes — at any depth
data.lt.home.title = "Naujas pavadinimas"
data.lt.home.hero  = Raw('<h1>Naujas herojus</h1>')
data.lt.home.tags.push("nauja")
data.en.about = { title: "About", hero: Raw('<h1>About us</h1>'), tags: [] }
delete data.lt.about

// persist (one write covers all mutations since last save)
data.save()
```

Property access, assignment, `delete`, array methods — at any depth. Nested object literals are themselves proxied lazily on access.

### `tson(filePath: string, options?: TsonOptions): TsonProxy`

Loads the file, validates rules 1–3, returns a Proxy over the default export.

```ts
type TsonOptions = {
  autoSave?: boolean   // default: false
}
```

- `autoSave: true` saves on every mutation. Use this in one-shot scripts (e.g. an LLM tool call that runs `node script.ts file key value` once).
- Default `false`: caller must call `data.save()` explicitly. This matches the JSON workflow (mutate freely, write once).

### Reading

| Source value | What property access returns |
|---|---|
| String literal `"x"` | JS string `"x"` (no quotes) |
| Number literal `42` | JS number `42` |
| Boolean literal `true` | JS boolean `true` |
| **Object literal** `{ ... }` | A proxied nested object; recurse with the same rules |
| Array literal `[ ... ]` | A proxied array; elements follow the same rules per element |
| JSX element `<h1>hi</h1>` | Raw source text `'<h1>hi</h1>'` |
| Identifier reference `TAGLINE` | Raw source text `'TAGLINE'` |
| Call expression `getHero()` | Raw source text `'getHero()'` |
| Any other TS expression | Raw source text |
| Shorthand property `hero,` | Raw source text `'hero'` (the identifier name) |

The asymmetry: literal structure (`{}`, `[]`, primitives) is parsed and proxied; non-literal expressions stay as source text. So a hand-written `{ a: 1, b: 2 }` becomes a navigable proxy, but `someHelper()` (which might also evaluate to an object at runtime) stays a string. This matches what's actually editable.

This is intentionally asymmetric (primitives parse, expressions stay as text) because LLM scripts and template-style code want the source text directly without extra unwrapping.

If you need the raw source of a primitive (e.g. you want the literal `"\"My Site\""` including quotes), use the escape hatch `data.$raw('title')`.

### Writing

| Assignment | What gets written |
|---|---|
| `data.k = "hello"` | `k: "hello"` (string literal) |
| `data.k = 42` | `k: 42` |
| `data.k = true` | `k: true` |
| `data.k = Raw('<h1>x</h1>')` | `k: <h1>x</h1>` |
| `data.k = Raw('1 + 2')` | `k: 1 + 2` |
| `data.k = [Raw('<li>a</li>'), Raw('<li>b</li>')]` | `k: [<li>a</li>, <li>b</li>]` |
| `data.k = ["a", "b", 3]` | `k: ["a", "b", 3]` |
| `data.k = { title: "X", count: 1 }` | `k: { title: "X", count: 1 }` |
| `data.k = { hero: Raw('<h1>X</h1>'), tags: ["a"] }` | `k: { hero: <h1>X</h1>, tags: ["a"] }` |

Plain JS values get written as the corresponding literal at every depth. `Raw(...)` at any depth becomes the verbatim expression. Assigning a value of an unsupported type (function, `undefined`, `null`, class instance other than `Raw`, etc.) throws `TsonTypeError`.

You can also assign through an existing proxy: `data.lt.home.title = "X"` finds the `title` `PropertyAssignment` deep in the AST and replaces only its initializer; the surrounding object is not rewritten.

### `Raw`

```ts
export class Raw {
  constructor(public readonly source: string) {}
  toString(): string { return this.source }
}
export const Raw = (source: string) => new Raw(source)   // callable convenience
```

`Raw` is the explicit signal "treat this string as a TS expression, not as a string literal." It exists only in memory; it's never written to the file.

### Array proxy

`data.someArray` returns a proxy that supports the same operations as a normal `Array` for the supported element types:

- Index reads: `data.features[0]`
- Index writes: `data.features[0] = Raw('<li>x</li>')`
- `length`
- `push`, `pop`, `shift`, `unshift`, `splice`
- `delete data.features[i]` (semantically: splice that index out)
- Iteration (`for...of`, `map`, `forEach`, etc.) — yields the same per-element shape as direct reads

Mutating array methods mark the file dirty; saving rewrites that array's source.

### Escape-hatch methods on the proxy

All `$`-prefixed so they can't collide with user keys. Available on every level of the proxy (root and nested objects):

| Method | Purpose |
|---|---|
| `proxy.$keys(): string[]` | Property names in source order at this level |
| `proxy.$has(key: string): boolean` | Key exists at this level |
| `proxy.$raw(key: string): string` | Raw source text of the value at `key`, regardless of type. For nested objects/arrays, returns the whole literal's source. |
| `data.$source(): string` | Full current file source as a string (root only) |
| `data.$dirty: boolean` | True if there are unsaved mutations (root only) |
| `data.$save(): void` | Same as `data.save()` (root only; alias for symmetry) |
| `data.$reload(): void` | Re-read the file from disk; discards unsaved mutations (root only) |

`save`/`$save`/`$dirty`/`$reload`/`$source` are root-only because saving is a whole-file operation. The other accessors work at any depth.

`save` is exposed as both `data.save()` and `data.$save()`. If a user has a top-level key literally named `save`, they should use `$save()` to disambiguate (and read it via `data.$raw('save')`).

---

## Errors

```ts
export class TsonError extends Error {}
export class TsonInvalidFileError extends TsonError {}   // file rules 1–3 violated
export class TsonKeyNotFoundError extends TsonError {}   // key doesn't exist on read of $raw, etc.
export class TsonTypeError extends TsonError {}          // unsupported value type, or wrong op for shape
export class TsonParseError extends TsonError {}         // a Raw(...) or post-mutation file failed to parse
```

`TsonParseError` is thrown by `save()` if the resulting file is not valid TypeScript (e.g. the user passed `Raw('this is not valid')`). The save is aborted; the on-disk file is untouched; `data.$dirty` stays true.

Property-access reads of nonexistent keys return `undefined` (matches JS object behavior, not an error). `$raw('missing')` throws `TsonKeyNotFoundError`.

---

## Round-trip guarantees

When the library writes the file, these properties hold:

1. **Everything outside the default-export object literal is byte-identical** to the input. Imports, type declarations, helper consts, top-level comments, the `satisfies` clause itself — all untouched.
2. **Comments inside the object literal are preserved**, including comments above, beside, or between properties and array elements.
3. **Property order is preserved.** New keys are appended at the end of the object literal.
4. **Untouched properties' formatting is byte-identical** to the input.
5. **Touched properties** may be reformatted by ts-morph's printer (line breaks and spacing inside the touched value). The library does not run a formatter; users wanting consistent style should run Prettier as a separate step.

The library's test suite must include a "human writes an idiosyncratic file with imports, helpers, comments, multi-line arrays → lib touches one key → diff is minimal and outside-default-export region is byte-identical" case.

---

## Validation

Run on `tson(filePath)`:

1. Filename ends in `.tson.ts` or `.tson.tsx`. → `TsonInvalidFileError`
2. Default export exists. → `TsonInvalidFileError`
3. Default export is an object literal expression (after unwrapping `satisfies`/`as`). → `TsonInvalidFileError`
4. Every computed property name in the object literal (recursively) resolves to a string/number constant via `getConstantValue`. → `TsonInvalidFileError` if not.

Run on `save()`:

5. After applying mutations to the AST, the file must still parse as valid TypeScript. → `TsonParseError`, save aborted.

Per-key validation (unsupported property kinds — spreads, methods, accessors) happens lazily on access of that key.

---

## Implementation notes

- All AST work uses `ts-morph`. No regex or string surgery on file contents.
- Use `project.addSourceFileAtPath(filePath)` to load files. Cache a single `Project` instance per `tson()` call (don't share across files unless you want to).
- The `Project` must have `compilerOptions.jsx` set (`"preserve"` is fine) so JSX initializers parse.
- Default export object: `file.getExportAssignment(d => !d.isExportEquals())` → `getExpression()`. If that expression is wrapped in a `SatisfiesExpression` (`{ ... } satisfies Foo`) or `AsExpression`, unwrap to its inner expression. Assert `ObjectLiteralExpression`.
- Property name reads:
  - `PropertyAssignment` / `ShorthandPropertyAssignment` with `Identifier` or `StringLiteral` name → use the name string.
  - `ComputedPropertyName` → call `project.getTypeChecker().compilerObject.getConstantValue(computedPropertyName.compilerNode.expression)`. If it returns a `string` or `number`, use that as the key. If `undefined`, throw `TsonInvalidFileError`.
- Property name writes (new keys only):
  - Always write as `Identifier` if the key string is a valid JS identifier, otherwise as `StringLiteral`. The library does not introduce computed-name syntax.
- Walk only `PropertyAssignment` and `ShorthandPropertyAssignment` items. Other property kinds (`SpreadAssignment`, methods, accessors) cause that property to throw `TsonTypeError` on access.
- Property value reads:
  - For `PropertyAssignment`: get its initializer.
    - `StringLiteral` / `NoSubstitutionTemplateLiteral` → parsed JS string.
    - `NumericLiteral` → parsed JS number.
    - `TrueKeyword` / `FalseKeyword` → JS boolean.
    - `ObjectLiteralExpression` → return a child proxy wrapping that node and a parent ref.
    - `ArrayLiteralExpression` → return an array proxy wrapping that node.
    - Anything else → `initializer.getText()`.
  - For `ShorthandPropertyAssignment`: return the identifier text via `getNameNode().getText()`.
- Property writes — convert the JS value to source text first, then apply:
  - `serialize(value)` recursively turns a JS value into source text:
    - `string` → JSON-encoded string literal (`"x"`).
    - `number` / `boolean` → its string form.
    - `Raw` instance → `value.source` verbatim.
    - `Array` → `[serialize(e0), serialize(e1), ...].join(', ')` wrapped in `[]`.
    - Plain `Object` → `{ k0: serialize(v0), k1: serialize(v1), ... }` (keys quoted only if not valid identifiers).
    - Anything else → `TsonTypeError`.
  - For an existing key: `propAssignment.setInitializer(serialize(value))`.
  - For a new key: `obj.addPropertyAssignment({ name, initializer: serialize(value) })`.
- `delete`: `obj.getProperty(key)?.remove()`.
- Arrays: `ArrayLiteralExpression` — `.getElements()`, `.addElement(text)`, `.insertElement(i, text)`, `.removeElement(i)`. Element reads use the same primitive-parsing rule; element writes use `serialize`.
- Save: `file.saveSync()` (the API is synchronous).
- After save, re-validate by calling `file.getPreEmitDiagnostics()` (or simply re-parsing). On error: throw `TsonParseError` and revert the in-memory file using `file.refreshFromFileSystemSync()` so the next mutation starts from the last good state.
- The Proxy:
  - One root proxy per `tson()` call, plus child proxies created lazily for nested object literals and array literals.
  - `get` trap: handles `$`-prefixed methods, `save` (root only), then property reads.
  - `set` trap: validates value type, serializes, applies via ts-morph on the wrapped node, marks the root dirty (or triggers a save if `autoSave`).
  - `deleteProperty` trap: removes the property from the wrapped object literal.
  - `ownKeys` / `getOwnPropertyDescriptor`: implement so `Object.keys(proxy)`, spreads, and `for...in` work and reflect current keys.
  - Each child proxy holds a reference to its `ObjectLiteralExpression` (or `ArrayLiteralExpression`) and a back-pointer to the root for dirty-flagging and `autoSave`.
  - Child proxies are weak-cached per AST node so `data.lt.home === data.lt.home` within a session, but the cache is invalidated whenever the parent's value at that key is replaced (the new node gets a fresh proxy).

---

## Dependencies

```json
{
  "dependencies": {
    "ts-morph": "^21.0.0",
    "typescript": "^5.0.0"
  }
}
```

---

## File structure

```
tson-core.ts       — the main module (single file)
```

One file. A factory function `tson()`, a `Raw` class, error classes, the `Tson` type. No classes for the proxy itself — build it inline in the factory.

---

## Example usage

### Vue project layout

```
src/
  data/
    site.tson.tsx
  types/
    Site.ts
  enums/
    index.ts             — exports Lang, Page
  components/
    Home.vue
scripts/
  translate-page.ts      ← uses tson-core
```

`Home.vue` imports `site.tson.tsx` directly and renders it. `scripts/translate-page.ts` uses `tson-core` to mutate the same file.

### A human script (nested edits)

```ts
import { tson, Raw } from 'tson-core'

const data = tson('./src/data/site.tson.tsx')
data.lt.home.title = "Naujas pavadinimas"
data.lt.home.hero  = Raw('<HeroBanner variant="small" />')
data.lt.home.tags.push("nauja")
data.save()
```

### A thin LLM-callable script (nested path)

```ts
// set.ts — usage: node set.ts <file> <dot.path.to.key> <value> [string|raw]
import { tson, Raw } from 'tson-core'

const [file, path, value, kind = 'raw'] = process.argv.slice(2)
const data = tson(file, { autoSave: true })

const segments = path.split('.')
const leaf = segments.pop()!
const parent = segments.reduce((node, seg) => node[seg], data as any)
parent[leaf] = kind === 'string' ? value : Raw(value)
```

LLM tool calls:
- `node set.ts site.tson.tsx lt.home.hero '<h1>Naujas herojus</h1>'`
- `node set.ts site.tson.tsx lt.home.title 'Sveiki' string`

### LLM-driven translation (nested)

```ts
// translate.ts — usage: node translate.ts <file> <dot.path> <targetLang>
import { tson, Raw } from 'tson-core'

const [file, path, lang] = process.argv.slice(2)
const data = tson(file, { autoSave: true })

const segments = path.split('.')
const leaf = segments.pop()!
const parent = segments.reduce((node, seg) => node[seg], data as any)
const source = parent.$raw(leaf)

const translated = await callLLM(`Translate this to ${lang}, keep JSX intact: ${source}`)
parent[leaf] = Raw(translated)
```

A user can build a CLI on top of this in a few dozen lines. The library doesn't ship one; it gives the primitives that make one trivial.
