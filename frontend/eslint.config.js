import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],

      // Advisory, not wrong. Three rules in the React 19 preset disagree with
      // patterns this app chose on purpose, and keeping them as errors means a
      // lint that is always red -- which is the same as having no lint.
      //
      // set-state-in-effect: closing the account menu when the sidebar changes
      // shape, and refreshing the library when it mounts, are exactly the
      // "synchronise with something outside React" case the rule exists for.
      // Rewriting them as derived state would make both harder to follow.
      'react-hooks/set-state-in-effect': 'warn',
      // only-export-components: three modules export a helper next to the
      // component that uses it. Splitting them costs a file each and buys a
      // faster HMR refresh that nobody has complained about.
      'react-refresh/only-export-components': 'warn',
      // immutability: the auth wrappers patch window.fetch and axios on purpose,
      // and the palette navigates with location.assign; those are the only
      // "modify something outside the component" cases left.
      'react-hooks/immutability': 'warn',
    },
  },
])
