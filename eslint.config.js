// @ts-check
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['research/**', 'dist/**', 'node_modules/**'] },
  tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
)
