// Только для сборки: в dev появление новых записей не должно вызывать HMR.
export const urls = import.meta.glob<string>('/coursework/experiments/recordings/*.crowdrec', {
  eager: true,
  query: '?url&no-inline',
  import: 'default',
})
