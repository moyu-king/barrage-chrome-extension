import antfu from '@antfu/eslint-config'

export default antfu({
  // 可选的配置项
  typescript: true,
  vue: true,
  rules: {
    'no-console': 'off',
  },
  ignores: [
    'src/protobuf/**/*',
    'dist/**',
    'public/**',
    '.husky/**',
    'output/**',
    'coverage/**',
    'temp/**',
    '**/__snapshots__/**',
    '**/.*rc.{js,cjs}',
    '**/*.{css,pcss,scss,svg}',
    '**/*.min.*',
    '**/LICENSE*',
    '**/CHANGELOG.md',
    '**/{package-lock.json,pnpm-lock.yaml,yarn.lock}',
  ],
}, {
  files: ['tests/**/*.test.ts'],
  rules: { 'test/no-import-node-test': 'off' },
})
