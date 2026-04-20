import {
  ModuleKind,
  ModuleResolutionKind,
  Project,
  ScriptTarget,
  SyntaxKind,
} from 'ts-morph'
import type {
  ArrayLiteralExpression,
  ComputedPropertyName,
  Node,
  ObjectLiteralExpression,
  PropertyAssignment,
  ShorthandPropertyAssignment,
  SourceFile,
} from 'ts-morph'
import { JsxEmit } from 'typescript'
import * as path from 'path'

// ============================================================
// Public types
// ============================================================

export type TsonPrimitive = string | number | boolean

export type TsonValue =
  | TsonPrimitive
  | unknown
  | TsonValue[]
  | { [key: string]: TsonValue }

export type Tson = { [key: string]: TsonValue }

export type TsonOptions = {
  autoSave?: boolean
}

// ============================================================
// Typed proxy shape (when caller passes a generic to `tson<T>()`)
// ============================================================

type TsonNodeMethods<T> = {
  $keys(): Extract<keyof T, string>[]
  $has(key: string): boolean
  $raw(key: Extract<keyof T, string>): string
}

// Recursive wrapper: arrays stay as arrays (Array methods Just Work),
// objects gain `$`-methods at each level, primitives are unchanged.
// Note: leaf values that are not primitives (e.g. JSX) are typed as the
// user wrote them (e.g. `VNode`) for intellisense, but at runtime reads
// return raw source strings. Cast when you actually need to consume them.
export type TsonNode<T> = T extends ReadonlyArray<unknown>
  ? T
  : T extends object
    ? { [K in keyof T]: TsonNode<T[K]> } & TsonNodeMethods<T>
    : T

export type TsonRoot<T> = TsonNode<T> & {
  save(): void
  $save(): void
  readonly $dirty: boolean
  $reload(): void
  $source(): string
}

// ============================================================
// Raw — marker for "treat this string as a TS expression, not as a literal"
// ============================================================

const RAW_TAG = Symbol.for('tson.raw')

// Runtime brand — internal. The public `Raw<T>` type below pretends to be
// the target node type so call sites need no `as` casts.
interface RawBrand {
  readonly [RAW_TAG]: true
  readonly source: string
  toString(): string
}

// Public alias — kept for users who want to type a parameter as "any Raw".
export type Raw<T = unknown> = TsonNode<T>

export function Raw<T = unknown>(source: string): TsonNode<T> {
  const value: RawBrand = {
    [RAW_TAG]: true,
    source,
    toString: () => source,
  }
  return value as unknown as TsonNode<T>
}

const isRaw = (v: unknown): v is RawBrand =>
  typeof v === 'object' &&
  v !== null &&
  (v as Record<symbol, unknown>)[RAW_TAG] === true

// ============================================================
// Errors
// ============================================================

export class TsonError extends Error {
  constructor(message: string) {
    super(message)
    this.name = this.constructor.name
  }
}
export class TsonInvalidFileError extends TsonError {}
export class TsonKeyNotFoundError extends TsonError {}
export class TsonTypeError extends TsonError {}
export class TsonParseError extends TsonError {}
export class TsonStaleHandleError extends TsonError {}

// ============================================================
// Internal state
// ============================================================

type State = {
  project: Project
  sourceFile: SourceFile
  rootObject: ObjectLiteralExpression
  filePath: string
  dirty: boolean
  autoSave: boolean
}

// ============================================================
// Public factory
// ============================================================

export function tson<T = any>(
  filePath: string,
  options: TsonOptions = {},
): TsonRoot<T> {
  const absPath = path.resolve(filePath)

  if (!/\.tson\.tsx?$/.test(absPath)) {
    throw new TsonInvalidFileError(
      `File must end in .tson.ts or .tson.tsx: ${absPath}`,
    )
  }

  const project = new Project({
    compilerOptions: {
      target: ScriptTarget.ESNext,
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.Bundler,
      jsx: JsxEmit.Preserve,
      allowImportingTsExtensions: true,
      noEmit: true,
      strict: false,
      skipLibCheck: true,
    },
  })
  const sourceFile = project.addSourceFileAtPath(absPath)
  // Ensure imports are resolved so the type checker can fold enum members.
  project.resolveSourceFileDependencies()

  const rootObject = getDefaultExportObjectLiteral(sourceFile)

  const state: State = {
    project,
    sourceFile,
    rootObject,
    filePath: absPath,
    dirty: false,
    autoSave: !!options.autoSave,
  }

  validateComputedKeys(state, rootObject)

  return makeObjectProxy(state, [], true) as TsonRoot<T>
}

// ============================================================
// File parsing
// ============================================================

function getDefaultExportObjectLiteral(file: SourceFile): ObjectLiteralExpression {
  const exportAssign = file.getExportAssignment((d) => !d.isExportEquals())
  if (!exportAssign) {
    throw new TsonInvalidFileError('No default export found')
  }
  let expr: Node = exportAssign.getExpression()
  while (
    expr.getKind() === SyntaxKind.SatisfiesExpression ||
    expr.getKind() === SyntaxKind.AsExpression
  ) {
    expr = (expr as unknown as { getExpression(): Node }).getExpression()
  }
  if (expr.getKind() !== SyntaxKind.ObjectLiteralExpression) {
    throw new TsonInvalidFileError(
      'Default export must be an object literal expression',
    )
  }
  return expr as ObjectLiteralExpression
}

function validateComputedKeys(state: State, obj: ObjectLiteralExpression): void {
  for (const prop of obj.getProperties()) {
    if (prop.getKind() !== SyntaxKind.PropertyAssignment) continue
    const pa = prop as PropertyAssignment
    const name = pa.getNameNode()
    if (name.getKind() === SyntaxKind.ComputedPropertyName) {
      const resolved = resolveComputedKey(state, name as ComputedPropertyName)
      if (resolved === undefined) {
        throw new TsonInvalidFileError(
          `Computed property name does not resolve to a string/number constant: ${name.getText()}`,
        )
      }
    }
    const init = pa.getInitializer()
    if (init) descendForValidation(state, init)
  }
}

function descendForValidation(state: State, node: Node): void {
  if (node.getKind() === SyntaxKind.ObjectLiteralExpression) {
    validateComputedKeys(state, node as ObjectLiteralExpression)
  } else if (node.getKind() === SyntaxKind.ArrayLiteralExpression) {
    for (const el of (node as ArrayLiteralExpression).getElements()) {
      descendForValidation(state, el)
    }
  }
}

function resolveComputedKey(
  state: State,
  computed: ComputedPropertyName,
): string | number | undefined {
  const innerExpr = computed.getExpression()

  // Direct literal node
  if (innerExpr.getKind() === SyntaxKind.StringLiteral) {
    return (innerExpr as unknown as { getLiteralValue(): string }).getLiteralValue()
  }
  if (innerExpr.getKind() === SyntaxKind.NumericLiteral) {
    return (innerExpr as unknown as { getLiteralValue(): number }).getLiteralValue()
  }

  // Type-based: works for enum members typed as a string/number literal type.
  const type = innerExpr.getType()
  if (type.isStringLiteral() || type.isNumberLiteral()) {
    const v = type.getLiteralValue()
    if (typeof v === 'string' || typeof v === 'number') return v
  }

  // Fallback to the raw TS checker constant-value evaluator.
  const checker = state.project.getTypeChecker().compilerObject
  const value = checker.getConstantValue(
    innerExpr.compilerNode as Parameters<typeof checker.getConstantValue>[0],
  )
  if (typeof value === 'string' || typeof value === 'number') return value

  return undefined
}

function getPropertyKey(
  state: State,
  prop: PropertyAssignment | ShorthandPropertyAssignment,
): string {
  if (prop.getKind() === SyntaxKind.ShorthandPropertyAssignment) {
    return (prop as ShorthandPropertyAssignment).getName()
  }
  const pa = prop as PropertyAssignment
  const name = pa.getNameNode()
  if (name.getKind() === SyntaxKind.ComputedPropertyName) {
    const resolved = resolveComputedKey(state, name as ComputedPropertyName)
    if (resolved === undefined) {
      throw new TsonInvalidFileError(
        `Computed property name does not resolve: ${name.getText()}`,
      )
    }
    return String(resolved)
  }
  return pa.getName()
}

// ============================================================
// Path-based AST resolution
// ============================================================
//
// Proxies do NOT close over AST node references. They close over a path
// (a list of object keys / array indices from root). On every access the
// current AST node is re-resolved from `state.rootObject`. This means:
//   - $reload() can swap `state.rootObject` for a fresh tree and existing
//     proxies keep working.
//   - Mutations elsewhere in the tree don't invalidate sibling proxies.
//   - If a path no longer resolves (e.g. a parent key was deleted), the
//     proxy throws TsonStaleHandleError with an actionable message instead
//     of leaking ts-morph "node was forgotten" internals.

function findPropInObject(
  state: State,
  obj: ObjectLiteralExpression,
  key: string,
): PropertyAssignment | ShorthandPropertyAssignment | undefined {
  for (const prop of obj.getProperties()) {
    const k = prop.getKind()
    if (
      k !== SyntaxKind.PropertyAssignment &&
      k !== SyntaxKind.ShorthandPropertyAssignment
    )
      continue
    const named = prop as PropertyAssignment | ShorthandPropertyAssignment
    try {
      if (getPropertyKey(state, named) === key) return named
    } catch {
      // unresolvable key, skip
    }
  }
  return undefined
}

function listKeysInObject(
  state: State,
  obj: ObjectLiteralExpression,
): string[] {
  const keys: string[] = []
  for (const prop of obj.getProperties()) {
    const k = prop.getKind()
    if (
      k !== SyntaxKind.PropertyAssignment &&
      k !== SyntaxKind.ShorthandPropertyAssignment
    )
      continue
    try {
      keys.push(
        getPropertyKey(
          state,
          prop as PropertyAssignment | ShorthandPropertyAssignment,
        ),
      )
    } catch {
      // skip
    }
  }
  return keys
}

function resolveObjectAt(
  state: State,
  path: readonly string[],
): ObjectLiteralExpression {
  let node: Node = state.rootObject
  for (let i = 0; i < path.length; i++) {
    const step = path[i]!
    const k = node.getKind()
    if (k === SyntaxKind.ObjectLiteralExpression) {
      const prop = findPropInObject(state, node as ObjectLiteralExpression, step)
      if (!prop) {
        throw new TsonStaleHandleError(
          `Path no longer exists: ${path.slice(0, i + 1).join('.')}`,
        )
      }
      const init =
        prop.getKind() === SyntaxKind.PropertyAssignment
          ? (prop as PropertyAssignment).getInitializer()
          : undefined
      if (!init) {
        throw new TsonStaleHandleError(
          `Path is no longer an object/array: ${path.slice(0, i + 1).join('.')}`,
        )
      }
      node = init
    } else if (k === SyntaxKind.ArrayLiteralExpression) {
      const idx = Number(step)
      if (!Number.isInteger(idx) || idx < 0) {
        throw new TsonStaleHandleError(
          `Bad array index in path at ${path.slice(0, i + 1).join('.')}`,
        )
      }
      const els = (node as ArrayLiteralExpression).getElements()
      if (idx >= els.length) {
        throw new TsonStaleHandleError(
          `Array index out of bounds at ${path.slice(0, i + 1).join('.')}`,
        )
      }
      node = els[idx]!
    } else {
      throw new TsonStaleHandleError(
        `Cannot descend into ${node.getKindName()} at ${path.slice(0, i).join('.') || '<root>'}`,
      )
    }
  }
  if (node.getKind() !== SyntaxKind.ObjectLiteralExpression) {
    throw new TsonStaleHandleError(
      `Expected object at ${path.join('.') || '<root>'}, found ${node.getKindName()}`,
    )
  }
  return node as ObjectLiteralExpression
}

function resolveArrayAt(
  state: State,
  path: readonly string[],
): ArrayLiteralExpression {
  // Resolve to the parent object then descend the final step which must be
  // an array initializer. For simplicity, re-walk from root using the same
  // rules as resolveObjectAt but allowing array as the terminal node.
  let node: Node = state.rootObject
  for (let i = 0; i < path.length; i++) {
    const step = path[i]!
    const k = node.getKind()
    if (k === SyntaxKind.ObjectLiteralExpression) {
      const prop = findPropInObject(state, node as ObjectLiteralExpression, step)
      if (!prop) {
        throw new TsonStaleHandleError(
          `Path no longer exists: ${path.slice(0, i + 1).join('.')}`,
        )
      }
      const init =
        prop.getKind() === SyntaxKind.PropertyAssignment
          ? (prop as PropertyAssignment).getInitializer()
          : undefined
      if (!init) {
        throw new TsonStaleHandleError(
          `Path is no longer an object/array: ${path.slice(0, i + 1).join('.')}`,
        )
      }
      node = init
    } else if (k === SyntaxKind.ArrayLiteralExpression) {
      const idx = Number(step)
      if (!Number.isInteger(idx) || idx < 0) {
        throw new TsonStaleHandleError(
          `Bad array index in path at ${path.slice(0, i + 1).join('.')}`,
        )
      }
      const els = (node as ArrayLiteralExpression).getElements()
      if (idx >= els.length) {
        throw new TsonStaleHandleError(
          `Array index out of bounds at ${path.slice(0, i + 1).join('.')}`,
        )
      }
      node = els[idx]!
    } else {
      throw new TsonStaleHandleError(
        `Cannot descend into ${node.getKindName()} at ${path.slice(0, i).join('.') || '<root>'}`,
      )
    }
  }
  if (node.getKind() !== SyntaxKind.ArrayLiteralExpression) {
    throw new TsonStaleHandleError(
      `Expected array at ${path.join('.') || '<root>'}, found ${node.getKindName()}`,
    )
  }
  return node as ArrayLiteralExpression
}

// ============================================================
// Object proxy
// ============================================================

function makeObjectProxy(
  state: State,
  path: readonly string[],
  isRoot: boolean,
): unknown {
  const getNode = (): ObjectLiteralExpression => resolveObjectAt(state, path)

  return new Proxy(Object.create(null) as Record<string, unknown>, {
    get(_t, key) {
      if (typeof key === 'symbol') return undefined
      if (isRoot) {
        if (key === 'save' || key === '$save') return () => save(state)
        if (key === '$reload') return () => reload(state)
        if (key === '$source') return () => state.sourceFile.getFullText()
        if (key === '$dirty') return state.dirty
      }
      if (key === '$keys') return () => listKeysInObject(state, getNode())
      if (key === '$has')
        return (k: string) => !!findPropInObject(state, getNode(), k)
      if (key === '$raw') {
        return (k: string): string => {
          const node = getNode()
          const prop = findPropInObject(state, node, k)
          if (!prop) throw new TsonKeyNotFoundError(`Key not found: ${k}`)
          if (prop.getKind() === SyntaxKind.PropertyAssignment) {
            const init = (prop as PropertyAssignment).getInitializer()
            if (!init) throw new TsonKeyNotFoundError(`Key has no value: ${k}`)
            return init.getText()
          }
          return (prop as ShorthandPropertyAssignment).getName()
        }
      }
      const node = getNode()
      const k = String(key)
      const prop = findPropInObject(state, node, k)
      if (!prop) return undefined
      return readPropertyValue(state, prop, [...path, k])
    },
    set(_t, key, value) {
      if (typeof key === 'symbol') return false
      writeProperty(state, getNode(), String(key), value)
      markDirty(state)
      return true
    },
    deleteProperty(_t, key) {
      if (typeof key === 'symbol') return false
      const node = getNode()
      const prop = findPropInObject(state, node, String(key))
      if (!prop) return true
      prop.remove()
      markDirty(state)
      return true
    },
    has(_t, key) {
      if (typeof key === 'symbol') return false
      return !!findPropInObject(state, getNode(), String(key))
    },
    ownKeys() {
      return listKeysInObject(state, getNode())
    },
    getOwnPropertyDescriptor(_t, key) {
      if (typeof key === 'symbol') return undefined
      if (!findPropInObject(state, getNode(), String(key))) return undefined
      return {
        enumerable: true,
        configurable: true,
        writable: true,
        value: undefined,
      }
    },
  })
}

function readPropertyValue(
  state: State,
  prop: PropertyAssignment | ShorthandPropertyAssignment,
  path: readonly string[],
): unknown {
  if (prop.getKind() === SyntaxKind.ShorthandPropertyAssignment) {
    return (prop as ShorthandPropertyAssignment).getName()
  }
  const init = (prop as PropertyAssignment).getInitializer()
  if (!init) return undefined
  return readValue(state, init, path)
}

function readValue(
  state: State,
  node: Node,
  path: readonly string[],
): unknown {
  switch (node.getKind()) {
    case SyntaxKind.StringLiteral:
    case SyntaxKind.NoSubstitutionTemplateLiteral:
      return (node as unknown as { getLiteralValue(): string }).getLiteralValue()
    case SyntaxKind.NumericLiteral:
      return (node as unknown as { getLiteralValue(): number }).getLiteralValue()
    case SyntaxKind.TrueKeyword:
      return true
    case SyntaxKind.FalseKeyword:
      return false
    case SyntaxKind.ObjectLiteralExpression:
      return makeObjectProxy(state, path, false)
    case SyntaxKind.ArrayLiteralExpression:
      return makeArrayProxy(state, path)
    default:
      return node.getText()
  }
}

function writeProperty(
  state: State,
  node: ObjectLiteralExpression,
  key: string,
  value: unknown,
): void {
  const text = serialize(value)
  for (const prop of node.getProperties()) {
    const k = prop.getKind()
    if (
      k !== SyntaxKind.PropertyAssignment &&
      k !== SyntaxKind.ShorthandPropertyAssignment
    )
      continue
    const named = prop as PropertyAssignment | ShorthandPropertyAssignment
    let propKey: string
    try {
      propKey = getPropertyKey(state, named)
    } catch {
      continue
    }
    if (propKey !== key) continue
    if (k === SyntaxKind.PropertyAssignment) {
      ;(named as PropertyAssignment).setInitializer(text)
    } else {
      const idx = node.getProperties().indexOf(named)
      named.remove()
      node.insertPropertyAssignment(idx, {
        name: formatKey(key),
        initializer: text,
      })
    }
    return
  }
  node.addPropertyAssignment({ name: formatKey(key), initializer: text })
}

// ============================================================
// Array proxy
// ============================================================

function makeArrayProxy(state: State, path: readonly string[]): unknown {
  const getNode = (): ArrayLiteralExpression => resolveArrayAt(state, path)

  const at = (i: number): unknown => {
    const node = getNode()
    const els = node.getElements()
    if (i < 0 || i >= els.length) return undefined
    return readValue(state, els[i]!, [...path, String(i)])
  }

  return new Proxy([] as unknown[], {
    get(_t, key) {
      if (key === 'length') return getNode().getElements().length
      if (key === Symbol.iterator) {
        return function* () {
          const node = getNode()
          const els = node.getElements()
          for (let i = 0; i < els.length; i++) {
            yield readValue(state, els[i]!, [...path, String(i)])
          }
        }
      }
      if (key === 'push') {
        return (...items: unknown[]): number => {
          const node = getNode()
          for (const item of items) node.addElement(serialize(item))
          markDirty(state)
          return node.getElements().length
        }
      }
      if (key === 'pop') {
        return (): unknown => {
          const node = getNode()
          const els = node.getElements()
          if (els.length === 0) return undefined
          const lastIdx = els.length - 1
          const last = readValue(state, els[lastIdx]!, [
            ...path,
            String(lastIdx),
          ])
          node.removeElement(lastIdx)
          markDirty(state)
          return last
        }
      }
      if (key === 'shift') {
        return (): unknown => {
          const node = getNode()
          const els = node.getElements()
          if (els.length === 0) return undefined
          const first = readValue(state, els[0]!, [...path, '0'])
          node.removeElement(0)
          markDirty(state)
          return first
        }
      }
      if (key === 'unshift') {
        return (...items: unknown[]): number => {
          const node = getNode()
          for (let i = items.length - 1; i >= 0; i--) {
            node.insertElement(0, serialize(items[i]))
          }
          markDirty(state)
          return node.getElements().length
        }
      }
      if (key === 'splice') {
        return (
          start: number,
          deleteCount = 0,
          ...items: unknown[]
        ): unknown[] => {
          const node = getNode()
          const removed: unknown[] = []
          for (let i = 0; i < deleteCount; i++) {
            const cur = node.getElements()
            if (start >= cur.length) break
            removed.push(readValue(state, cur[start]!, [...path, String(start)]))
            node.removeElement(start)
          }
          for (let i = items.length - 1; i >= 0; i--) {
            node.insertElement(start, serialize(items[i]))
          }
          if (deleteCount > 0 || items.length > 0) markDirty(state)
          return removed
        }
      }
      if (typeof key === 'string') {
        const idx = Number(key)
        if (Number.isInteger(idx) && idx >= 0) return at(idx)
      }
      return undefined
    },
    set(_t, key, value) {
      if (typeof key !== 'string') return false
      const idx = Number(key)
      if (!Number.isInteger(idx) || idx < 0) return false
      const node = getNode()
      const els = node.getElements()
      if (idx < els.length) {
        node.removeElement(idx)
        node.insertElement(idx, serialize(value))
      } else {
        node.addElement(serialize(value))
      }
      markDirty(state)
      return true
    },
    deleteProperty(_t, key) {
      if (typeof key !== 'string') return false
      const idx = Number(key)
      if (!Number.isInteger(idx) || idx < 0) return false
      const node = getNode()
      const els = node.getElements()
      if (idx < els.length) {
        node.removeElement(idx)
        markDirty(state)
      }
      return true
    },
    has(_t, key) {
      if (key === 'length') return true
      if (typeof key === 'string') {
        const idx = Number(key)
        if (Number.isInteger(idx) && idx >= 0)
          return idx < getNode().getElements().length
      }
      return false
    },
    ownKeys() {
      const len = getNode().getElements().length
      const keys: string[] = []
      for (let i = 0; i < len; i++) keys.push(String(i))
      keys.push('length')
      return keys
    },
    getOwnPropertyDescriptor(_t, key) {
      if (key === 'length') {
        return {
          enumerable: false,
          configurable: false,
          writable: true,
          value: getNode().getElements().length,
        }
      }
      if (typeof key === 'string') {
        const idx = Number(key)
        const len = getNode().getElements().length
        if (Number.isInteger(idx) && idx >= 0 && idx < len) {
          return {
            enumerable: true,
            configurable: true,
            writable: true,
            value: undefined,
          }
        }
      }
      return undefined
    },
  })
}

// ============================================================
// Serialize JS value -> source text
// ============================================================

function serialize(value: unknown): string {
  if (isRaw(value)) return value.source
  if (value === null) {
    throw new TsonTypeError('null is not a supported tson value')
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TsonTypeError(`non-finite number: ${value}`)
    }
    return String(value)
  }
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) {
    return '[' + value.map(serialize).join(', ') + ']'
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    const body = entries
      .map(([k, v]) => `${formatKey(k)}: ${serialize(v)}`)
      .join(', ')
    return `{ ${body} }`
  }
  throw new TsonTypeError(`unsupported value type: ${typeof value}`)
}

const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function formatKey(k: string): string {
  return IDENT_RE.test(k) ? k : JSON.stringify(k)
}

// ============================================================
// Save / reload
// ============================================================

function markDirty(state: State): void {
  state.dirty = true
  if (state.autoSave) save(state)
}

function save(state: State): void {
  if (!state.dirty) return
  // Best-effort post-mutation syntax check.
  const program = state.project.getProgram().compilerObject
  const synDiags = program.getSyntacticDiagnostics(state.sourceFile.compilerNode)
  if (synDiags.length > 0) {
    const messages = synDiags
      .map((d) =>
        typeof d.messageText === 'string'
          ? d.messageText
          : d.messageText.messageText,
      )
      .join('; ')
    state.sourceFile.refreshFromFileSystemSync()
    state.rootObject = getDefaultExportObjectLiteral(state.sourceFile)
    state.dirty = false
    throw new TsonParseError(
      `File would have syntax errors after save: ${messages}`,
    )
  }
  state.sourceFile.saveSync()
  state.dirty = false
}

function reload(state: State): void {
  state.sourceFile.refreshFromFileSystemSync()
  state.rootObject = getDefaultExportObjectLiteral(state.sourceFile)
  state.dirty = false
}
