import base from './vitest.config.ts'

// VueUse uses an inline Vitest project with its own file discovery. The root CLI --exclude
// doesn't reach it, so put the benchmark's shared exclusion list on the project itself.
const excludes = JSON.parse(process.env.ND_BENCHMARK_EXCLUDES!) as string[]
const browser = base.test!.projects!.find(project =>
  typeof project === 'object' && 'test' in project && project.test?.name === 'browser',
)
if (!browser || typeof browser !== 'object' || !('test' in browser))
  throw new Error('VueUse browser project not found')

export default {
  ...base,
  test: {
    ...base.test,
    projects: base.test!.projects!.map(project => project === browser
      ? { ...browser, test: { ...browser.test, exclude: [...(browser.test?.exclude ?? []), ...excludes] } }
      : project),
  },
}
