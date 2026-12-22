import { main } from '../common/release-version';

// The implementation moved to `src/common/release-version.ts` (F049). This
// path stays because every published Maven library's `release:version` task
// runs `lib/java/release-version.js`.
export * from '../common/release-version';

if (require.main === module) {
  main(process.argv.slice(2), process.env);
}
