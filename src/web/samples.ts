/** What the sample app is built with. */
export interface SampleAppOptions {
  /** The app's name, shown as the page title. */
  readonly title: string;
  readonly vueRouter: boolean;
  readonly pinia: boolean;
}

/** `index.html`, the page Vite builds. */
export function indexHtml(title: string): string[] {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="UTF-8" />',
    '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `    <title>${title}</title>`,
    '  </head>',
    '  <body>',
    '    <div id="app"></div>',
    '    <script type="module" src="/src/main.ts"></script>',
    '  </body>',
    '</html>',
  ];
}

/** The app's own `vite.config.mts`. */
export const VITE_CONFIG = [
  "import { defineConfig, mergeConfig } from 'vitest/config';",
  "import base from './vite.base.mts';",
  '',
  '// Your own Vite and Vitest settings. The shared ones are in vite.base.mts.',
  'export default mergeConfig(base, defineConfig({}));',
];

/** The app's own `eslint.config.mts`. */
export const ESLINT_CONFIG = [
  "import base from './eslint.base.mts';",
  '',
  '// Add your own rules and ignores after the base. The shared ones are in eslint.base.mts.',
  'export default [...base];',
];

/** The files of `src/`, by path relative to it. Imports are relative, so they hold for any `pathAlias`. */
export function sampleSources(options: SampleAppOptions): Record<string, string> {
  const files: Record<string, string[]> = {
    'main.ts': [
      ...(options.pinia ? ["import { createPinia } from 'pinia';"] : []),
      "import { createApp } from 'vue';",
      "import App from './App.vue';",
      ...(options.vueRouter ? ["import router from './router';"] : []),
      '',
      'const app = createApp(App);',
      ...(options.pinia ? ['app.use(createPinia());'] : []),
      ...(options.vueRouter ? ['app.use(router);'] : []),
      "app.mount('#app');",
    ],
    'App.vue': options.vueRouter
      ? [
        '<script setup lang="ts">',
        "import { RouterView } from 'vue-router';",
        '</script>',
        '',
        '<template>',
        '  <RouterView />',
        '</template>',
      ]
      : [
        '<script setup lang="ts">',
        "import HomePage from './pages/HomePage.vue';",
        '</script>',
        '',
        '<template>',
        `  <HomePage title="${options.title}" />`,
        '</template>',
      ],
    'pages/HomePage.vue': [
      '<script setup lang="ts">',
      'defineProps<{ title: string }>();',
      '</script>',
      '',
      '<template>',
      '  <main>',
      '    <h1>{{ title }}</h1>',
      '  </main>',
      '</template>',
    ],
    'pages/__tests__/HomePage.test.ts': [
      "import { mount } from '@vue/test-utils';",
      "import { expect, test } from 'vitest';",
      "import HomePage from '../HomePage.vue';",
      '',
      "test('shows its title', () => {",
      "  const page = mount(HomePage, { props: { title: 'Hello' } });",
      "  expect(page.get('h1').text()).toBe('Hello');",
      '});',
    ],
  };
  if (options.vueRouter) {
    files['router.ts'] = [
      "import { createRouter, createWebHistory } from 'vue-router';",
      "import HomePage from './pages/HomePage.vue';",
      '',
      'export default createRouter({',
      '  history: createWebHistory(import.meta.env.BASE_URL),',
      '  routes: [',
      `    { path: '/', name: 'home', component: HomePage, props: { title: '${options.title}' } },`,
      '  ],',
      '});',
    ];
  }
  return Object.fromEntries(Object.entries(files).map(([path, lines]) => [path, `${lines.join('\n')}\n`]));
}
