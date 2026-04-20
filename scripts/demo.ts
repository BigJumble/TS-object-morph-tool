import { readFileSync } from 'fs'
import { Raw, tson } from '../src/tson/tson.ts'
import type { Content } from '../src/data/content.tson.tsx'
import { Lang } from '../src/misc/types.ts'
import type { VNode } from 'vue'

const file = './src/data/content.tson.tsx'

console.log('--- BEFORE ---')
console.log(readFileSync(file, 'utf8'))

const data = tson<Content>(file)

console.log('\n--- READS (typed) ---')
console.log('top-level keys:     ', data.$keys())
console.log('lt sub-keys:        ', data[Lang.LT].$keys())
console.log('lt.home.title:      ', data[Lang.LT].home.title)
// JSX leaves: typed as VNode but read returns raw source string at runtime.
console.log('lt.home.hero (raw): ', data[Lang.LT].home.hero)
console.log('lt.home.tags:       ', [...data[Lang.LT].home.tags])
console.log('lt.home.tags[0]:    ', data[Lang.LT].home.tags[0])
console.log('lt.home.tags.length:', data[Lang.LT].home.tags.length)
console.log('en.about.title:     ', data[Lang.EN].about.title)

console.log('\n--- $raw ---')
console.log('lt.home raw hero:   ', data[Lang.LT].home.$raw('hero'))

console.log('\n--- MUTATIONS (typed) ---')
data[Lang.LT].home.title = 'Sveiki visi!'
data[Lang.LT].home.tags.push('atnaujinta')
// Raw<T>() returns the target node type, so no casts are needed.
data[Lang.EN].home.hero = Raw<VNode>('<h1 class="hero">Welcome, friends!</h1>')
data[Lang.LT].about.body = Raw<VNode>('<section><p>Atnaujinta istorija.</p></section>')
data[Lang.EN].about.body = Raw<VNode>('<section><p>Atnaujinta istorija.</p></section>')

// Strict structure: uncommenting the next line is a TS error because
// `Content` has no `ads` field.
// data.ads = ''

console.log('dirty:', data.$dirty)
data.save()
console.log('saved.')

console.log('\n--- AFTER ---')
console.log(readFileSync(file, 'utf8'))
