// Stress / smoke test for tson-core.
// Self-contained: writes a fixture, exercises the full API, asserts results.
//
// Run with:  npm run stress

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { resolve } from 'path'
import {
  Raw,
  TsonInvalidFileError,
  TsonKeyNotFoundError,
  TsonStaleHandleError,
  TsonTypeError,
  tson,
} from '../src/tson/tson.ts'
import { Lang } from '../src/misc/types.ts'

// ============================================================
// Fixture
// ============================================================

const FIXTURE_DIR = resolve('./scripts/.stress')
const FIXTURE = resolve(FIXTURE_DIR, 'stress.tson.tsx')

const FIXTURE_CONTENT = `import type { Tson } from '../../src/tson/tson.ts'
import { Lang } from '../../src/misc/types.ts'
import type { VNode } from 'vue'

// top-level comment, must survive
type Page = {
  title: string
  visits: number
  published: boolean
  tags: string[]
  hero: VNode
}

type Content = {
  [L in Lang]: { home: Page; about: Page }
} & {
  meta: {
    version: number
    nested: { deep: { value: string } }
    [key: string]: unknown
  }
}

export default {
  // i18n root
  [Lang.LT]: {
    home: {
      title: 'Pradžia', // home title
      visits: 100,
      published: true,
      tags: ['a', 'b', 'c'],
      hero: <h1 class="x">Sveiki</h1>,
    },
    about: {
      title: 'Apie',
      visits: 50,
      published: false,
      tags: [],
      hero: <p>Apie mus</p>,
    },
  },
  [Lang.EN]: {
    home: {
      title: 'Home',
      visits: 200,
      published: true,
      tags: ['x', 'y'],
      hero: <h1 class="x">Hi</h1>,
    },
    about: {
      title: 'About',
      visits: 75,
      published: false,
      tags: ['team'],
      hero: <p>About us</p>,
    },
  },
  meta: {
    version: 1,
    nested: { deep: { value: 'depth-3' } },
  },
} satisfies Content & Tson
`

function reset(): void {
  mkdirSync(FIXTURE_DIR, { recursive: true })
  writeFileSync(FIXTURE, FIXTURE_CONTENT, 'utf8')
}

// ============================================================
// Mini test harness
// ============================================================

let pass = 0
let fail = 0
const failures: string[] = []

function test(name: string, fn: () => void): void {
  try {
    fn()
    pass++
    console.log(`  PASS  ${name}`)
  } catch (e) {
    fail++
    const msg = e instanceof Error ? e.message : String(e)
    failures.push(`${name}: ${msg}`)
    console.log(`  FAIL  ${name}`)
    console.log(`        ${msg}`)
  }
}

function eq<T>(actual: T, expected: T, label?: string): void {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) {
    throw new Error(`${label ?? 'mismatch'}: expected ${b}, got ${a}`)
  }
}

function section(title: string): void {
  console.log(`\n=== ${title} ===`)
}

function assertThrows<E extends Error>(
  fn: () => void,
  Errcls: new (...args: any[]) => E,
): void {
  try {
    fn()
  } catch (e) {
    if (e instanceof Errcls) return
    throw new Error(
      `expected ${Errcls.name}, got ${(e as Error)?.constructor?.name ?? typeof e}: ${(e as Error)?.message}`,
    )
  }
  throw new Error(`expected throw of ${Errcls.name}, no throw`)
}

// ============================================================
// Suite
// ============================================================

const t0Total = Date.now()

// ------------------------------------------------------------
section('READS')
reset()
{
  const data = tson(FIXTURE)
  test('top-level $keys', () =>
    eq(data.$keys().slice().sort(), ['en', 'lt', 'meta']))
  test('nested $keys', () =>
    eq(data[Lang.LT].$keys().slice().sort(), ['about', 'home']))
  test('read string', () => eq(data[Lang.LT].home.title, 'Pradžia'))
  test('read number', () => eq(data[Lang.LT].home.visits, 100))
  test('read boolean true', () => eq(data[Lang.LT].home.published, true))
  test('read boolean false', () => eq(data[Lang.LT].about.published, false))
  test('3-level deep nested read', () =>
    eq(data.meta.nested.deep.value, 'depth-3'))
  test('array indexed read', () => eq(data[Lang.LT].home.tags[0], 'a'))
  test('array length', () => eq(data[Lang.LT].home.tags.length, 3))
  test('array iteration', () =>
    eq([...data[Lang.LT].home.tags], ['a', 'b', 'c']))
  test('empty array length', () => eq(data[Lang.LT].about.tags.length, 0))
  test('empty array index undefined', () =>
    eq(data[Lang.LT].about.tags[0], undefined))
  test('JSX leaf reads as source string', () =>
    eq(data[Lang.LT].home.hero, '<h1 class="x">Sveiki</h1>'))
  test('$has true', () => eq(data.$has(Lang.LT), true))
  test('$has false', () => eq(data.$has('nope'), false))
  test('$raw returns source text', () =>
    eq(data[Lang.LT].home.$raw('title'), "'Pradžia'"))
  test('$dirty initially false', () => eq(data.$dirty, false))
  test('$source returns full file text', () => {
    const src = data.$source()
    if (typeof src !== 'string' || !src.includes('export default')) {
      throw new Error('expected full file text')
    }
  })
  test('Object.keys via ownKeys trap', () => {
    const keys = Object.keys(data).slice().sort()
    eq(keys, ['en', 'lt', 'meta'])
  })
  test('"in" operator via has trap', () => {
    if (!(Lang.LT in data)) throw new Error('"lt" should be in data')
    if ('nope' in data) throw new Error('"nope" should not be in data')
  })
}

// ------------------------------------------------------------
section('PRIMITIVE WRITES + PERSISTENCE')
reset()
{
  const d = tson(FIXTURE)
  d[Lang.LT].home.title = 'changed'
  d[Lang.LT].home.visits = 999
  d[Lang.LT].home.published = false
  test('$dirty after primitive write', () => eq(d.$dirty, true))
  test('reflects on read: string', () => eq(d[Lang.LT].home.title, 'changed'))
  test('reflects on read: number', () => eq(d[Lang.LT].home.visits, 999))
  test('reflects on read: bool', () => eq(d[Lang.LT].home.published, false))
  d.save()
  test('$dirty cleared after save', () => eq(d.$dirty, false))

  const d2 = tson(FIXTURE)
  test('persisted: string', () => eq(d2[Lang.LT].home.title, 'changed'))
  test('persisted: number', () => eq(d2[Lang.LT].home.visits, 999))
  test('persisted: bool', () => eq(d2[Lang.LT].home.published, false))
  test('untouched key untouched', () => eq(d2[Lang.EN].home.title, 'Home'))
}

// ------------------------------------------------------------
section('ARRAY MUTATIONS')
reset()
{
  const d = tson(FIXTURE)
  d[Lang.EN].about.tags.push('extra')
  test('push: length', () => eq(d[Lang.EN].about.tags.length, 2))
  test('push: contents', () =>
    eq([...d[Lang.EN].about.tags], ['team', 'extra']))

  d[Lang.EN].about.tags.unshift('first')
  test('unshift: length', () => eq(d[Lang.EN].about.tags.length, 3))
  test('unshift: ordering', () =>
    eq([...d[Lang.EN].about.tags], ['first', 'team', 'extra']))

  const popped = d[Lang.EN].about.tags.pop()
  test('pop: returned value', () => eq(popped, 'extra'))
  test('pop: length', () => eq(d[Lang.EN].about.tags.length, 2))

  const shifted = d[Lang.EN].about.tags.shift()
  test('shift: returned value', () => eq(shifted, 'first'))
  test('shift: length', () => eq(d[Lang.EN].about.tags.length, 1))

  d[Lang.LT].home.tags[1] = 'B'
  test('indexed set: in-place replace', () => eq(d[Lang.LT].home.tags[1], 'B'))

  const removed = d[Lang.LT].home.tags.splice(0, 1, 'X', 'Y')
  test('splice: returned removed', () => eq(removed, ['a']))
  test('splice: result', () =>
    eq([...d[Lang.LT].home.tags], ['X', 'Y', 'B', 'c']))

  d[Lang.LT].about.tags.push('only')
  test('push into empty array', () =>
    eq([...d[Lang.LT].about.tags], ['only']))

  d.save()
  const d2 = tson(FIXTURE)
  test('arrays persisted', () =>
    eq([...d2[Lang.LT].home.tags], ['X', 'Y', 'B', 'c']))
  test('empty-then-pushed array persisted', () =>
    eq([...d2[Lang.LT].about.tags], ['only']))
}

// ------------------------------------------------------------
section('JSX VIA Raw<T>')
reset()
{
  const d = tson(FIXTURE)
  d[Lang.LT].home.hero = Raw('<div class="new">hello</div>')
  test('Raw written, read back as source', () =>
    eq(d[Lang.LT].home.hero, '<div class="new">hello</div>'))
  d.save()
  const d2 = tson(FIXTURE)
  test('Raw persisted', () =>
    eq(d2[Lang.LT].home.hero, '<div class="new">hello</div>'))
}

// ------------------------------------------------------------
section('DELETES')
reset()
{
  const d = tson(FIXTURE)
  delete (d.meta as any).version
  test('delete reflected in $has', () => eq(d.meta.$has('version'), false))
  test('siblings remain', () => eq(d.meta.$has('nested'), true))
  d.save()
  const d2 = tson(FIXTURE)
  test('delete persisted', () => eq(d2.meta.$has('version'), false))
}

// ------------------------------------------------------------
section('NEW KEY ADDS')
reset()
{
  const d = tson(FIXTURE)
  ;(d.meta as any).newKey = 'new-value'
  ;(d.meta as any).numberKey = 42
  ;(d.meta as any).boolKey = true
  test('add: string reflects', () => eq((d.meta as any).newKey, 'new-value'))
  test('add: number reflects', () => eq((d.meta as any).numberKey, 42))
  test('add: bool reflects', () => eq((d.meta as any).boolKey, true))
  d.save()
  const d2 = tson(FIXTURE)
  test('add: string persisted', () => eq((d2.meta as any).newKey, 'new-value'))
  test('add: number persisted', () => eq((d2.meta as any).numberKey, 42))
  test('add: bool persisted', () => eq((d2.meta as any).boolKey, true))
}

// ------------------------------------------------------------
section('NESTED OBJECT REPLACE')
reset()
{
  const d = tson(FIXTURE)
  ;(d.meta as any).nested = { deep: { value: 'replaced' } }
  test('nested object replaced', () =>
    eq((d.meta as any).nested.deep.value, 'replaced'))
  d.save()
  const d2 = tson(FIXTURE)
  test('nested replace persisted', () =>
    eq((d2.meta as any).nested.deep.value, 'replaced'))
}

// ------------------------------------------------------------
section('$reload (discards changes)')
reset()
{
  const d = tson(FIXTURE)
  d[Lang.LT].home.title = 'temp-change'
  test('$dirty true before reload', () => eq(d.$dirty, true))
  d.$reload()
  test('$dirty false after reload', () => eq(d.$dirty, false))
  test('value reverted from disk via root', () =>
    eq(d[Lang.LT].home.title, 'Pradžia'))

  // Pre-existing nested handles must keep working after $reload thanks to
  // path-resolved proxies (Option C).
  const homeHandle = d[Lang.LT].home
  d[Lang.LT].home.title = 'mutated again'
  test('nested handle reflects pre-reload mutation', () =>
    eq(homeHandle.title, 'mutated again'))
  d.$reload()
  test('nested handle survives $reload', () =>
    eq(homeHandle.title, 'Pradžia'))

  // Stale path: pull a handle, delete its parent key, accessing should now
  // throw TsonStaleHandleError instead of leaking a ts-morph error.
  const aboutHandle = d[Lang.EN].about
  delete (d[Lang.EN] as any).about
  test('stale handle throws TsonStaleHandleError', () => {
    assertThrows(() => {
      void aboutHandle.title
    }, TsonStaleHandleError)
  })
}

// ------------------------------------------------------------
section('save() idempotency')
reset()
{
  const d = tson(FIXTURE)
  d[Lang.LT].home.visits = 42
  d.save()
  const after1 = readFileSync(FIXTURE, 'utf8')
  d.save() // no-op since not dirty
  const after2 = readFileSync(FIXTURE, 'utf8')
  test('double save is no-op on disk', () => eq(after1, after2))
}

// ------------------------------------------------------------
section('ROUND-TRIP PRESERVATION')
reset()
{
  const d = tson(FIXTURE)
  d[Lang.LT].home.title = 'temp'
  d[Lang.LT].home.title = 'Pradžia after edit'
  d.save()
  const after = readFileSync(FIXTURE, 'utf8')

  test('top-level comment preserved', () =>
    eq(after.includes('// top-level comment'), true))
  test('inline comment preserved', () =>
    eq(after.includes('// home title'), true))
  test('"i18n root" comment preserved', () =>
    eq(after.includes('// i18n root'), true))
  test('imports preserved', () =>
    eq(after.includes("import { Lang }"), true))
  test('type-import preserved', () =>
    eq(after.includes("import type { Tson }"), true))
  test('Page type alias preserved', () =>
    eq(after.includes('type Page'), true))
  test('Content type alias preserved', () =>
    eq(after.includes('type Content'), true))
  test('satisfies clause preserved', () =>
    eq(after.includes('satisfies Content & Tson'), true))
  test('computed key [Lang.LT] preserved', () =>
    eq(after.includes('[Lang.LT]'), true))
  test('computed key [Lang.EN] preserved', () =>
    eq(after.includes('[Lang.EN]'), true))
  test('untouched JSX literal preserved', () =>
    eq(after.includes('<h1 class="x">Hi</h1>'), true))
  test('untouched empty array preserved as []', () =>
    eq(after.includes('tags: []'), true))
}

// ------------------------------------------------------------
section('ERROR CASES')
test('non-existent file throws', () => {
  assertThrows(() => {
    tson(resolve(FIXTURE_DIR, 'does-not-exist.tson.tsx'))
  }, Error)
})
test('invalid extension throws TsonInvalidFileError', () => {
  const bad = resolve(FIXTURE_DIR, 'bad.txt')
  writeFileSync(bad, 'export default {}', 'utf8')
  try {
    assertThrows(() => tson(bad), TsonInvalidFileError)
  } finally {
    if (existsSync(bad)) rmSync(bad)
  }
})
test('missing default export throws TsonInvalidFileError', () => {
  const bad = resolve(FIXTURE_DIR, 'no-default.tson.tsx')
  writeFileSync(bad, 'export const foo = 1\n', 'utf8')
  try {
    assertThrows(() => tson(bad), TsonInvalidFileError)
  } finally {
    if (existsSync(bad)) rmSync(bad)
  }
})
test('default export not an object literal throws', () => {
  const bad = resolve(FIXTURE_DIR, 'bad-default.tson.tsx')
  writeFileSync(bad, 'export default 42\n', 'utf8')
  try {
    assertThrows(() => tson(bad), TsonInvalidFileError)
  } finally {
    if (existsSync(bad)) rmSync(bad)
  }
})

reset()
{
  const d = tson(FIXTURE)
  test('$raw on missing key throws TsonKeyNotFoundError', () => {
    assertThrows(() => d.$raw('nope' as any), TsonKeyNotFoundError)
  })
  test('writing null throws TsonTypeError', () => {
    assertThrows(() => {
      ;(d.meta as any).version = null
    }, TsonTypeError)
  })
  test('writing NaN throws TsonTypeError', () => {
    assertThrows(() => {
      ;(d.meta as any).version = NaN
    }, TsonTypeError)
  })
  test('writing Infinity throws TsonTypeError', () => {
    assertThrows(() => {
      ;(d.meta as any).version = Infinity
    }, TsonTypeError)
  })
  test('writing undefined throws (unsupported value type)', () => {
    assertThrows(() => {
      ;(d.meta as any).version = undefined
    }, TsonTypeError)
  })
  test('writing function throws (unsupported value type)', () => {
    assertThrows(() => {
      ;(d.meta as any).version = () => 1
    }, TsonTypeError)
  })
}

// ------------------------------------------------------------
section('AUTO-SAVE')
reset()
{
  const d = tson(FIXTURE, { autoSave: true })
  d[Lang.LT].home.title = 'auto'
  test('autoSave wrote to disk immediately', () => {
    const onDisk = readFileSync(FIXTURE, 'utf8')
    if (!onDisk.includes('"auto"') && !onDisk.includes("'auto'")) {
      throw new Error('expected on-disk file to contain new title')
    }
  })
  test('$dirty cleared by autoSave', () => eq(d.$dirty, false))
}

// ------------------------------------------------------------
section('STRESS: many mutations')
reset()
{
  const d = tson(FIXTURE)
  const N = 200
  const tPushStart = Date.now()
  for (let i = 0; i < N; i++) {
    d[Lang.EN].home.tags.push(`tag-${i}`)
  }
  const tPush = Date.now() - tPushStart
  test(`pushed ${N} elements`, () =>
    eq(d[Lang.EN].home.tags.length, 2 + N))
  console.log(`        push x${N} took ${tPush}ms`)

  const tPopStart = Date.now()
  for (let i = 0; i < N / 2; i++) {
    d[Lang.EN].home.tags.pop()
  }
  const tPop = Date.now() - tPopStart
  test(`popped ${N / 2} elements`, () =>
    eq(d[Lang.EN].home.tags.length, 2 + N / 2))
  console.log(`        pop  x${N / 2} took ${tPop}ms`)

  const tSaveStart = Date.now()
  d.save()
  const tSave = Date.now() - tSaveStart
  test('save completes under 5s', () => {
    if (tSave > 5000) throw new Error(`save took ${tSave}ms`)
  })
  console.log(`        save took ${tSave}ms`)

  const d2 = tson(FIXTURE)
  test('stress contents persisted', () =>
    eq(d2[Lang.EN].home.tags.length, 2 + N / 2))
  test('stress: first pushed value persisted', () =>
    eq(d2[Lang.EN].home.tags[2], 'tag-0'))
}

// ------------------------------------------------------------
section('STRESS: many keys on one object')
reset()
{
  const d = tson(FIXTURE)
  const N = 100
  for (let i = 0; i < N; i++) {
    ;(d.meta as any)[`k${i}`] = i
  }
  test(`added ${N} new keys`, () => eq(d.meta.$keys().length >= N, true))
  d.save()
  const d2 = tson(FIXTURE)
  let ok = true
  for (let i = 0; i < N; i++) {
    if ((d2.meta as any)[`k${i}`] !== i) {
      ok = false
      break
    }
  }
  test(`${N} keys all read back correctly`, () => eq(ok, true))
}

// ============================================================
// Summary
// ============================================================

const elapsed = Date.now() - t0Total
console.log(`\n${'='.repeat(48)}`)
console.log(`  ${pass} passed, ${fail} failed  (${elapsed}ms)`)
console.log('='.repeat(48))

if (fail > 0) {
  console.log('\nFailures:')
  failures.forEach((f) => console.log(`  - ${f}`))
  process.exit(1)
}
