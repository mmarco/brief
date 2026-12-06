import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import DiagramFigure from './DiagramFigure.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('DiagramFigure', DiagramFigure);
  },
} satisfies Theme;
