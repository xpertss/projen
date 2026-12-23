import { github } from 'projen';
import { CommonCodeOptions } from '../common/code-options';
import { SonarScanOptions } from '../common/sonar-options';

/** Options for {@link VueViteAppProject}. */
export interface VueViteAppProjectOptions extends SonarScanOptions, CommonCodeOptions {
  /**
   * The npm package name, usually scoped (`@acme/web`).
   */
  readonly name: string;

  /**
   * One-line description, for `package.json`.
   * @default - none
   */
  readonly description?: string;

  /**
   * Directory of the project.
   * @default "."
   */
  readonly outdir?: string;

  /**
   * The GitHub repo, as `https://github.com/<owner>/<repo>`. npm refuses a
   * trusted publish whose `package.json` names another repo.
   * @default - `https://github.com/<scope>/<name>` for a scoped `name`;
   * required for an unscoped one
   */
  readonly repositoryUrl?: string;

  /**
   * More runtime dependencies, as `name@version`.
   * @default []
   */
  readonly deps?: string[];

  /**
   * More build dependencies, as `name@version`. Naming one the type already
   * adds replaces its version.
   * @default []
   */
  readonly devDeps?: string[];

  /**
   * Add `vue-router`, and a router to the sample app.
   * @default true
   */
  readonly vueRouter?: boolean;

  /**
   * Add `pinia`, installed in the sample app.
   * @default true
   */
  readonly pinia?: boolean;

  /**
   * Import aliases, as alias to directory. Both TypeScript and Vite are
   * configured from it.
   * @default { "@": "src" }
   */
  readonly pathAlias?: { [alias: string]: string };

  /**
   * What the dev server passes on to a backend, as path prefix to URL.
   * @default { "/api": "http://localhost:8080" }
   */
  readonly devProxy?: { [path: string]: string };

  /**
   * Directories of code taken over from another project. It is type-checked
   * and linted like the rest, but free of the rules about formatting,
   * naming and style. It must be TypeScript too.
   * @default []
   */
  readonly vendorDirs?: string[];

  /**
   * The lowest major version to release. While it is unset, versions stay
   * below 1.0.0 and a breaking change raises the minor version.
   * @default - 0.x versions
   */
  readonly minMajorVersion?: number;

  /**
   * SPDX identifier for the generated `LICENSE`.
   * @default "MIT"
   */
  readonly license?: string;

  /**
   * Copyright owner named in the `LICENSE`.
   * @default "Xpert Software"
   */
  readonly copyrightOwner?: string;

  /**
   * Copyright period named in the `LICENSE`.
   * @default - the current year
   */
  readonly copyrightPeriod?: string;

  /**
   * Write a projen-managed `.editorconfig`.
   * @default true
   */
  readonly editorconfig?: boolean;

  /**
   * How projen's own automation (the dependency-upgrade pull request)
   * authenticates to the GitHub API.
   * @default - GitHub App using the `PROJEN_APP_ID` and
   *            `PROJEN_APP_PRIVATE_KEY` secrets
   */
  readonly projenCredentials?: github.GithubCredentials;
}
