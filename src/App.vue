<script setup lang="ts">
import { ref } from 'vue'
import content from './data/content.tson.tsx'
import { Lang } from './misc/types'

const lang = ref<Lang>(Lang.LT)
const langs: Lang[] = [Lang.LT, Lang.EN]
</script>

<template>
  <main class="page">
    <nav class="lang-switch">
      <button
        v-for="l in langs"
        :key="l"
        :class="{ active: l === lang }"
        @click="lang = l"
      >
        {{ l.toUpperCase() }}
      </button>
    </nav>

    <section class="block">
      <h2>{{ content[lang].home.title }}</h2>
      <component :is="() => content[lang].home.hero" />
      <ul class="tags">
        <li v-for="tag in content[lang].home.tags" :key="tag">#{{ tag }}</li>
      </ul>
    </section>

    <section class="block">
      <h2>{{ content[lang].about.title }}</h2>
      <component :is="() => content[lang].about.body" />
    </section>
  </main>
</template>

<style scoped>
.page {
  max-width: 640px;
  margin: 2rem auto;
  padding: 0 1rem;
  font-family: system-ui, sans-serif;
  color: #eee;
}
.lang-switch {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 1.5rem;
}
.lang-switch button {
  padding: 0.4rem 0.8rem;
  border: 1px solid #444;
  background: #222;
  color: #eee;
  border-radius: 0.4rem;
  cursor: pointer;
}
.lang-switch button.active {
  background: #4a9eff;
  border-color: #4a9eff;
  color: #000;
}
.block {
  margin-bottom: 2rem;
  padding: 1rem 1.25rem;
  background: #1a1a1a;
  border: 1px solid #333;
  border-radius: 0.5rem;
}
.block :deep(.hero) {
  font-size: 1.6rem;
  margin: 0 0 0.5rem;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  list-style: none;
  padding: 0;
  margin: 0.5rem 0 0;
}
.tags li {
  font-size: 0.85rem;
  background: #2a2a2a;
  border: 1px solid #444;
  padding: 0.2rem 0.5rem;
  border-radius: 0.3rem;
  color: #ccc;
}
</style>
