<script setup lang="ts">
import { withBase } from 'vitepress';

defineProps<{ name: string; title: string; height: number }>();
</script>

<template>
  <figure class="brief-diagram">
    <iframe
      :src="withBase('/diagrams/' + name + '.html')"
      :title="title"
      :height="height + 20"
      loading="lazy"
      sandbox=""
    ></iframe>
    <figcaption>
      <a :href="withBase('/diagrams/' + name + '.html')" target="_blank" rel="noopener">
        Open diagram in a new tab<span class="visually-hidden"> — {{ title }}</span>
      </a>
    </figcaption>
  </figure>
</template>

<style scoped>
.brief-diagram {
  margin: 1.5rem 0;
}
iframe {
  display: block;
  width: 100%;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  color-scheme: light;
}
:global(.dark) iframe {
  color-scheme: dark;
}
figcaption {
  margin-top: 0.25rem;
  font-size: 0.8rem;
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
</style>
