import type { VNode } from 'vue'
import type { Tson } from '../tson/tson'
import { Lang } from '../misc/types'

export type Content = {
  [L in Lang]: {
    home: {
      title: string
      hero: VNode
      tags: string[]
    }
    about: {
      title: string
      body: VNode
    }
  }
}

// lmao test
export default {
  [Lang.LT]: {
    home: {
      title: "Sveiki visi!",
      hero: <h1 class="hero">Sveiki atvykę</h1>,
      tags: ['pradžia', 'naujienos', "atnaujinta"],
    }, //test2 
    about: {
      title: 'Apie mus',
      body: <section><p>Atnaujinta istorija.</p></section>,
    },
  },
  [Lang.EN]: {
    home: {
      title: 'Hello',
      hero: <h1 class="hero">Welcome, friends!</h1>,
      tags: ['home', 'news'],
    },
    about: {
      title: 'About us',
      body: <section><p>Atnaujinta istorija.</p></section>,
    },
  },
} satisfies Content & Tson
