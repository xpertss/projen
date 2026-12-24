# @xpertss/projen-types

Projen project types for CDK/TypeScript and Java/Maven projects.

Instead of hand-maintaining `pom.xml`, `cdk.json`, and GitHub workflows, you declare a project type in a `.projenrc.ts` file and let [projen](https://github.com/projen/projen) generate (and keep up to date) the whole scaffold: build files, source skeletons, CI workflows, and deploy pipelines.

## Project types at a glance

| Type | What it is | Publishes to | Generated workflows |
| --- | --- | --- | --- |
| `CdkInfraProject` | Pure-infrastructure CDK stacks (CloudFront, Route53, SQS, API Gateway, Cognito, ECR/ECS for externally-built images) | - | `build` (PR checks), `deploy` (push to `main`, OIDC into AWS), `codeindex` |
| `CdkAppProject` | Full TypeScript service behind API Gateway: infra + app source + database | - | `build`, `deploy` (push to `main`), `app-build` (PR checks), `codeindex` |
| `JavaMavenProject` | Plain Maven project, single- or multi-module, no framework | - | `build`, `upgrade` (nightly report), `codeindex` |
| `JavaLibraryProject` | Reusable Java library | Maven Central | `build`, `upgrade` (nightly report), `codeindex`, `publish-maven-central` |
| `OpenApiContractProject` | OpenAPI specs with a Java and an optional TypeScript client | Maven Central, npmjs.com | `build` (with the `contract` job), `upgrade` (nightly report), `codeindex`, `publish-maven-central` |
| `JavaAppProject` | GUI/TUI/CLI Java application | GitHub Packages | `build`, `upgrade` (nightly report), `codeindex`, `publish-ghpackages` |
| `JavaSpringBootProject` | Spring Boot on Maven, single- or multi-module, **no Docker** | - | `build`, `upgrade` (nightly report), `codeindex` |
| `JavaServiceProject` | Spring Boot service deployed as a container | Docker Hub | `build`, `upgrade` (nightly report), `codeindex`, `publish-docker`, `deploy-cdk` |
| `GitHubActionProject` | Reusable GitHub Action or Workflow | GitHub Releases | `build`, `test-dogfood`, `sonar`, `release` |
| `ContainerImageProject` | Container images built from Containerfiles, with no application code | GHCR (signed, with provenance) | `image` (PR checks), `release`, `rebuild` (weekly), `reject-release` |
| `DnfRepositorySiteProject` | A signed DNF repository that indexes other repos' GitHub Release RPMs, in channels | GitHub Pages | `site` (PR checks), `rebuild-index` |
| `VueViteAppProject` | Vue 3 single-page app built with Vite, TypeScript only | npmjs.com (the built assets) | `build` (PR checks), `release` (push to `main`), `upgrade-main` (nightly PR), `codeindex` |

The Java types are layered, so pick the lowest layer that does what you need:

```text
JavaMavenProject            java_maven         Maven only; single- or multi-module; any supported Java line
├── JavaLibraryProject      java_library       + Maven Central publish (signed, from Actions), release profile
│   └── OpenApiContractProject  open_api_contract  + specs jar, Java and TypeScript clients, Spectral, oasdiff checks
├── JavaAppProject          java_app           + GitHub Packages publish
└── JavaSpringBootProject   java_spring_boot   + Spring Boot BOM and executable-jar repackaging; no Docker/Flyway/CDK
    └── JavaServiceProject  java_service       + Docker publish, Flyway, CDK deploy hook (single-module)
```

Any of them except `JavaLibraryProject` can also ship signed RPMs on GitHub Releases, and signed container images on GHCR (see [Packaging deployables](#packaging-deployables)).

Every Java type targets a configurable Java line (`javaVersion`: `17`, `21` or `25`; see [Java version support](#java-version-support)), and every one except `JavaServiceProject` can be a multi-module Maven reactor (see [JavaMavenProject](#javamavenproject)). Every Java type also generates the code index (`codeindex.yml`).

One foundation class is also exported for advanced use: `CdkTypescriptProject` (shared CDK + TypeScript base for the CDK types).

All project types:

- run a **drift check** in PR builds - a job that re-runs projen and fails if generated files were hand-edited. Edit `.projenrc.ts`, then run `npx projen`; never edit generated files directly.
- authenticate core projen's own automation (self-mutation push, dependency-upgrade PRs) where a type generates those workflows with the org's **`builder` GitHub App** by default - a token is minted per-run and expires after an hour, so no long-lived PAT is required. Commits and PRs are attributed to `builder[bot]`. Switch to a different App (or custom secret names) or back to a PAT with the `projenCredentials` option. Nothing else - including the drift check's PR comment and the dogfood - needs a secret.
- make all publishing **manual** (workflow_dispatch) rather than on every merge. The exceptions are the `release` of `GitHubActionProject` and `VueViteAppProject`, which runs on every `feat:` or `fix:` pushed to `main`, and the CDK types' `deploy`, which deploys the stacks on every push to `main` through the org-wide `gha-cdk-deploy` OIDC role (see [Deploying the CDK app](#deploying-the-cdk-app)).
- offer an opt-in SonarCloud scan (`sonar.yml`) on any type via `sonarHostUrl` (see [SonarCloud (opt-in)](#sonarcloud-opt-in)).

## Getting started

How you start depends on what is already in the directory:

| Starting point | Do this |
| --- | --- |
| Empty directory | `projen new --from` (below) |
| Existing repo, no `.projenrc.ts` | `projen new --from ... --no-git` (below) |
| A `.projenrc.ts` but no `.projen/` directory - copied from another repo, or one of the [examples](#examples) pasted into a fresh repo | [Starting from an existing `.projenrc.ts`](#starting-from-an-existing-projenrcts) |

Scaffold the repo with projen's own bootstrap, pointed at this package:

```bash
mkdir my-project && cd my-project
git init
npx projen new --from @xpertss/projen-types cdk_infra --name my-project
```

That writes a starter `.projenrc.ts`, synthesizes the whole scaffold and
installs dependencies. The type names `projen new` accepts are `cdk_infra`,
`cdk_app`, `java_maven`, `java_library`, `open_api_contract`, `java_app`,
`java_spring_boot`, `java_service`, `git_hub_action`, `container_image`,
`dnf_repository_site` and `vue_vite_app`; pass a bogus one to have it list them.
Required options become flags: `--name` for every type, plus
`--group-id`/`--artifact-id` (Java). Any other plainly-typed option can be
passed the same way - `--sonar-host-url` (opt-in Sonar, all types),
`--java-version 17`, `--cdk-deploy-target-repo owner/repo`,
`--docker-registry docker.io/acme`, `--no-use-flyway`, and so on. Modules can't be
passed on the command line; add them to `.projenrc.ts` afterwards (see
[JavaMavenProject](#javamavenproject)).

**Adding projen to a repo that already has content.** `projen new` runs
`git init` and commits the scaffold by default. In a repo with existing work,
pass `--no-git` so it writes the files and leaves committing to you:

```bash
cd existing-repo
npx projen new --from @xpertss/projen-types java_spring_boot --name obeya --group-id org.xpertss.obeya --artifact-id obeya-parent --no-git
```

**Commit a lockfile.** The generated `build.yml` and drift check install the
toolchain with `npm ci`, which needs a committed `package-lock.json`, and
`projen new` doesn't always leave one behind. Run `npm install` once and
commit `package-lock.json` along with the scaffold. Without it those
workflows fail with an `::error::` that says exactly this. For the Java
types, `package.json` is generated, and it pins `projen` and
`@xpertss/projen-types` to **exact** versions (no `^`), so every machine and
CI run uses the same generator. A floating range would make the drift check
report the differences between generator versions as drift.

Commit the result. From then on, every change to the scaffold goes through
`.projenrc.ts` followed by `npx projen`:

```bash
npx projen
```

Every type scaffolds from that one command; no option is *required* that
`projen new` cannot pass. The structured options - `JavaServiceProject`'s
`environments` and `GitHubActionProject`'s `dogfood` - are ones projen's CLI
cannot render into a projenrc, so they are added afterwards by editing
`.projenrc.ts` and re-running `npx projen`. Leaving `dogfood` out (or a service's
`cdkDeployTargetRepo`) still generates the workflow, with one step that
fails and tells you what to add - a gate this package considers load-bearing
is allowed to be missing loudly, never silently.

The `name` option must match the `name` field in the project's `package.json` (for the CDK types). For the Java types it becomes the root pom's `<name>` and the generated `package.json` name.

> **Never write projen's generated-file marker text literally in `.projenrc.ts`.** projen deletes, as an orphaned generated file, any file containing the marker line (`~~ Generated by projen. To modify, ...`), and that includes `.projenrc.ts` itself. When you generate a file yourself (for example with `TextFile`), insert the marker through the file's `marker` property: ``file.addLine(`# ${file.marker}`)``.

## Starting from an existing `.projenrc.ts`

A directory that has a `.projenrc.ts` but no `.projen/` directory has never
been synthesized. This happens when you copy the rc from another repo, or paste
one of the [examples](#examples) into a fresh repo. In that state `npx projen`
fails with:

```
👾 Unable to find projen project. Use "projen new" to create a new project.
```

`npx projen` doesn't run `.projenrc.ts` itself. It runs the `default` task
listed in `.projen/tasks.json`, and that file is written by the first synth.
Do the first synth one of these two ways. After that, `npx projen` works as
usual.

**Option 1 (recommended): run `projen new` over the existing rc.** `projen
new` leaves an existing `.projenrc.ts` untouched and writes the rest of the
scaffold, `.projen/` included. Pass the type and its required flags as you
would for a new repo. Their values don't have to match your rc, because the
`npx projen` that follows re-synthesizes everything from the rc:

```bash
npx projen new --from @xpertss/projen-types git_hub_action --name pull-request --sonar-host-url https://sonarcloud.io --no-git
npx projen
```

The first command's output reflects only the flags. For example, a
`GitHubActionProject`'s `test-dogfood.yml` is still the failing placeholder.
The second command applies everything in the rc (`dogfood`, `environments`,
modules, and so on).

**Option 2 (Java types and `GitHubActionProject`): run the rc directly,
once.** The CDK types run their rc differently, so for those use option 1.
Install what the rc imports, give
ts-node a placeholder `tsconfig.projen.json` (the synth overwrites it with the
generated one), and run the same command the generated `default` task runs:

```bash
npm i -D projen @xpertss/projen-types constructs
echo '{}' > tsconfig.projen.json
npx -y -p ts-node@10.9.2 -p typescript@6.0.3 ts-node --project tsconfig.projen.json .projenrc.ts
npx projen
```

The `echo` line works in bash and PowerShell. Don't drop `--project`: without
a tsconfig, ts-node fails on Node 22+ with `Unknown file extension ".ts"`.

Either way, commit `.projen/` along with the rest of the scaffold. A fresh
clone then has its `tasks.json`, and `npx projen` works there straight away.

## Updating an existing project when this package changes

Your generated scaffold reflects the *installed* version of `@xpertss/projen-types` - `npx projen` reads your project type from the package in `node_modules`, not from this repository. So when this package ships a change (a bug fix, a new generated file, or altered workflow behavior), an existing project picks it up by bumping the dependency and re-synthesizing. A stale `node_modules` silently regenerates with the old behavior, so the bump is the load-bearing step.

Using the [`auto-commit` action](#githubactionproject) as a running example, say a new release adds the `# Purpose:` workflow header and SonarCloud wording. In the `auto-commit` repo:

```bash
npm view @xpertss/projen-types version                   # what's the newest release?
npm view @xpertss/projen-types peerDependencies.projen   # the projen it needs, e.g. ^0.105.6
npm i -D -E projen@^0.105.6 @xpertss/projen-types@latest # bump both, pinned exactly
npx projen                                               # re-synthesize every generated file
git diff                                                 # review before committing
```

Bump `projen` in the same command: the repo pins it exactly, so bumping only `@xpertss/projen-types` fails with `ERESOLVE` when the new release needs a newer `projen`. No generated workflow does this bump for you, not even the nightly `upgrade.yml`.

The diff here is the workflows gaining a `# Purpose:` comment and `sonar.yml` reflecting the SonarCloud wording. Commit the result with a normal `chore:` or `fix:` message - you never hand-edit the generated files themselves.

**When the Node version of the workflows changes.** The workflows run one pinned Node version, now 26 (it was 24). It comes with an upgrade of this package, like any other change to the workflows. If `npm ci` then fails in CI because `package-lock.json` is out of sync, the lockfile was written by an older npm: run `npm install` under Node 26 and commit the new `package-lock.json`. Your own machine may stay on an older Node (22.13 or later), except for `VueViteAppProject`, whose `engines.node` is now 26.

## Examples

Each example shows the `projen new` command first, then a fuller
`.projenrc.ts`. Run the command first, then replace the generated
`.projenrc.ts` with the example (or merge it in) and run `npx projen`. If you
pasted the example into a fresh repo first instead, see
[Starting from an existing `.projenrc.ts`](#starting-from-an-existing-projenrcts).

### CdkInfraProject

Pure infrastructure stacks with optional ECR/ECS and edge-networking constructs.

Scaffold it with the `cdk_infra` type:

```bash
npx projen new --from @xpertss/projen-types cdk_infra --name media-edge-infra
```

```typescript
// .projenrc.ts
import { CdkInfraProject } from '@xpertss/projen-types';

const project = new CdkInfraProject({
  name: 'media-edge-infra',
  edgeResources: ['cloudfront', 'route53', 'sqs'],
  ecrEcs: { enabled: true, externalImageSource: true },
});

project.synth();
```

You get:

- `cdk.json`, `cdk synth` / `cdk diff` / `cdk deploy` tasks, and the standard `AwsCdkTypeScriptApp` layout (CDK 2.273.0 by default).
- `.github/workflows/build.yml` - PR build that hard-fails on projen drift.
- `.github/workflows/deploy.yml` - deploys every stack on push to `main` (see [Deploying the CDK app](#deploying-the-cdk-app)).
- `.github/workflows/codeindex.yml` and a `codeindex` task - on push to `main`, when the push changed `.ts`/`.tsx` files under `src/` but not `.xss/`, regenerates the SCIP code index `.xss/index.scip` (`@sourcegraph/scip-typescript`, pinned as a dev dependency, covering `src/` only - not `.projenrc.ts` or the tests) and commits it straight to `main` as `chore: update code index`. The commit is pushed with the workflow's `GITHUB_TOKEN`, so it starts no further workflows, but the workflow's bot must be allowed to push to `main`. The same index builds locally with `npx projen codeindex` (Node 22.13 or later, dependencies installed). Turn it off with `publishCodeIndex: false`.
- `LICENSE` (MIT by default), `.editorconfig`, and the projen drift check.
- `src/constructs/edge-networking.ts` - helper constructs only for the requested `edgeResources` (`cloudfront`, `route53`, `apigateway`, `cognito`, `sqs`). Regenerated from that list, so not for editing.
- `src/constructs/ecr-ecs.ts` when `ecrEcs.enabled` - ECR repo + Fargate service; `externalImageSource: true` (default) means the service pulls an image built outside this repo. A stub, [written once](#starter-files).

#### Deploying the CDK app

Every CDK project (`CdkInfraProject` and `CdkAppProject`) gets one
`.github/workflows/deploy.yml`. It deploys into AWS through GitHub OIDC, with
no long-lived credentials:

- runs on `push` to `main` and on `workflow_dispatch`, with permissions exactly `id-token: write` and `contents: read`, and no GitHub Environment
- assumes `arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/gha-cdk-deploy` in `us-east-2` with `aws-actions/configure-aws-credentials`, sets up Node, then runs `npm ci` and `npx cdk deploy --all --require-approval never`

The account id comes only from the per-repo secret `AWS_ACCOUNT_ID`, so it never appears in the file. Public repos can't read org-level secrets, so set it on each repo:

```bash
gh secret set AWS_ACCOUNT_ID --body <account-id> -R <owner>/<repo>
```

The gate is the role's trust policy, which admits only the `main` branch of `xpertss` repos; protect `main` with a branch ruleset. A GitHub Environment on the job would change the OIDC `sub` away from the branch, so there is none - and no per-environment deploy matrix. The stacks name their own `env` in `src/main.ts`; anything that varies per stage belongs in the app, not the workflow.

### CdkAppProject

`CdkInfraProject` plus application source, a database construct, and an app-level build workflow.

Scaffold it with the `cdk_app` type:

```bash
npx projen new --from @xpertss/projen-types cdk_app --name video-api
```

```typescript
// .projenrc.ts
import { CdkAppProject } from '@xpertss/projen-types';

const project = new CdkAppProject({
  name: 'video-api',
  edgeResources: ['apigateway'],
  database: { engine: 'postgres', migrationTool: 'flyway' },
  appEntryPoint: 'src/app.ts',
});

project.synth();
```

Everything from `CdkInfraProject`, plus:

- `src/app.ts` - application entrypoint stub (`export function handler()`).
- `src/handlers/example.ts` - API Gateway proxy handler stub, with `@types/aws-lambda` added as a dev dependency.
- `src/constructs/database.ts` - a `Database` construct stub for the chosen engine (`postgres`/`mysql` -> RDS, `dynamodb` -> DynamoDB). `migrationTool` (no default, intentionally) is added as a dev dependency and referenced in the stub - wiring it up is left to you.
- `.github/workflows/app-build.yml` - runs the project's test task on every PR, then checks for projen drift.

<a id="starter-files"></a>The three source files are starter files: written once, then yours to edit. Changing an option later (such as `database.engine`) does not rewrite them; delete the file and run `npx projen` to get a fresh one.

### JavaMavenProject

A plain Maven build with no framework and no publish target. It's the base of every other Java type, and it's usable on its own. It's single-module until you add a module, then it's a multi-module reactor.

Scaffold it with the `java_maven` type:

```bash
npx projen new --from @xpertss/projen-types java_maven --name legacy-tools --group-id org.xpertss --artifact-id legacy-tools --java-version 17
```

**Single module:**

```typescript
// .projenrc.ts
import { JavaMavenProject } from '@xpertss/projen-types';

const project = new JavaMavenProject({
  name: 'legacy-tools',
  groupId: 'org.xpertss',
  artifactId: 'legacy-tools',
  javaVersion: '17',
});

project.addDependency('commons-io/commons-io@2.20.0');    // exact version
project.addTestDependency('org.assertj/assertj-core@3.27.3');

project.synth();
```

**Multi-module:** each `addModule()` call adds a module directory with its own generated `pom.xml`. The root pom becomes the `pom`-packaged reactor parent. Everything stays one projen project, with one `.projen/`, one `.gitignore` and one `tasks.json`.

```typescript
// .projenrc.ts
import { JavaMavenProject } from '@xpertss/projen-types';

const project = new JavaMavenProject({
  name: 'toolkit',
  groupId: 'org.xpertss.toolkit',
  artifactId: 'toolkit-parent',
  version: '0.1.0-SNAPSHOT',
  javaVersion: '17',
});

const model = project.addModule({ dir: 'toolkit-model', artifactId: 'toolkit-model', description: 'Domain model' });
const stub = project.addModule({ dir: 'tools/stub-model', artifactId: 'toolkit-stub-model' }); // nested dirs are fine
const cli = project.addModule({ dir: 'toolkit-cli', artifactId: 'toolkit-cli' });

stub.addModuleDependency(model);                     // sibling module: versionless
cli.addModuleDependency(model);
cli.addDependency('info.picocli/picocli@4.7.7');     // pinned: the version moves to the parent
cli.addDependency('org.yaml/snakeyaml');             // versionless: managed below
project.addManagedDependency('org.yaml/snakeyaml@2.4');
project.addBom('org.testcontainers/testcontainers-bom@1.21.3');

project.synth();
```

What the reactor looks like:

- **Root `pom.xml`:**
  - `<packaging>pom</packaging>`, with `<modules>` in `addModule` order.
  - `<dependencyManagement>` holds the BOM imports first (`type=pom`, `scope=import`), then every module at `${project.version}`, then every pinned version.
  - `<pluginManagement>` holds the plugin versions, and versionless `<plugins>` are inherited by every module: compiler, surefire, failsafe, jar, and enforcer.
  - `junit-jupiter` is a test dependency every module inherits. Its version comes from `junit-bom`, or from the Spring Boot BOM in the Spring Boot types.
- **Module `pom.xml`:** `<parent>` with the right `relativePath` (`tools/stub-model` → `../../pom.xml`), then `artifactId`, `name`, `description`, and versionless `<dependencies>`. Nothing else, unless the module adds plugins.
- A version given to `module.addDependency`/`addTestDependency`/`addPlugin` is moved into the parent's `<dependencyManagement>`/`<pluginManagement>`, so every module that uses an artifact gets the same version. Pinning one artifact at two different versions fails the synth.
- The synth fails with a clear message on:
  - two modules with the same `artifactId`
  - two modules with the same `dir`, or one `dir` nested inside another
  - a `dir` outside the repo
  - a module depending on itself
  - `packaging` set to anything but `pom` on a project with modules

You get:

- the root `pom.xml` (and one per module), written by this package:
  - **exact versions only**: a range such as `^1`, `~1.2` or `[1,2)` fails the synth
  - the compiler level, enforcer rule and JUnit line all follow `javaVersion`
- one Maven run per build. `npx projen build` synthesizes, then runs `mvn -B verify`: compile, unit tests (surefire), package, and `*IT` integration tests (failsafe). There is no `mvn deploy` and no `dist/`.
- `.github/workflows/build.yml`: a PR build that installs the pinned Node toolchain (`npm ci`) and the project's JDK (`actions/setup-java`, Maven cache), then runs `npx projen build`. The Maven build itself never runs a Sonar step - SonarCloud scanning is a separate, opt-in `sonar.yml` (set `sonarHostUrl`). See [Adding CI jobs](#adding-ci-jobs-to-a-java-project) and [SonarCloud (opt-in)](#sonarcloud-opt-in).
- `.github/workflows/upgrade.yml`: a nightly (03:00 UTC) **report** of available dependency and plugin updates in the job summary. It changes nothing, because every version comes from `.projenrc.ts`; apply an update there. Turn it off with `upgradeWorkflow: false`. The same report runs locally with `npx projen upgrade`. In CI it retries longer than Maven's default when Maven Central throttles the runner (HTTP 429), and it keeps a Maven cache separate from the build's.
- `.github/workflows/codeindex.yml`: on push to `main`, regenerates the SCIP code index `.xss/index.scip` (main and test sources, across all modules) when the push changed `.java` files but not `.xss/`, and commits it straight to `main` as `chore: update code index`. The commit is pushed with the workflow's `GITHUB_TOKEN`, so it starts no build, Sonar scan or release, but the workflow's bot must be allowed to push to `main`. A run that loses the push to a newer merge succeeds quietly, because the newer run regenerates the index. The same index builds locally with `npx projen codeindex` (JDK 17+ and Maven). It is not part of `npx projen build`: the index comes from a `scip` Maven profile that only `-Dscip` switches on, so an ordinary build is unchanged. The profile compiles with `scip-javac`, and `scip-java aggregate` (run through `exec-maven-plugin`, with a temporary patched `ScipWriter` for Windows) merges the result into `target/index.scip`; the task copies it to `.xss/` and normalizes it, so the same sources give the same bytes on any machine. A `.mvn/` directory marks the repository root for it. Turn it off with `publishCodeIndex: false`.
- the projen drift check, `LICENSE` (MIT by default), `.editorconfig`, and a generated `package.json` that pins the projen toolchain exactly.
- no sample code, unless `sample: true` on a single-module project.

### JavaLibraryProject

A reusable Java library published to Maven Central.

Scaffold it with the `java_library` type:

```bash
npx projen new --from @xpertss/projen-types java_library --name common-utils --group-id org.xpertss --artifact-id common-utils
```

```typescript
// .projenrc.ts
import { JavaLibraryProject } from '@xpertss/projen-types';

const project = new JavaLibraryProject({
  name: 'common-utils',
  groupId: 'org.xpertss',
  artifactId: 'common-utils',
  version: '0.1.0',
  description: 'Shared utilities',
  url: 'https://github.com/xpertss/common-utils',   // the GitHub repository: <scm> is derived from it
  developers: [{ name: 'Chris Floersch', organization: 'Xpert Software' }],
  sonarHostUrl: 'https://sonarcloud.io',   // opt-in: adds sonar.yml (see SonarCloud)
});

project.synth();
```

`description`, `url` and `developers` are required: Maven Central rejects a bundle whose pom lacks them, so synthesis fails without them. (`projen new` cannot pass `developers`, so it scaffolds without them; the first `npx projen` after you add them to `.projenrc.ts` enforces them.) The `<license>` is the `license` option, `MIT` by default.

You get everything from [`JavaMavenProject`](#javamavenproject), so modules work here too, plus:

- **A `release` profile** in the root pom, switched on only by `-P release`: `maven-source-plugin` and `maven-javadoc-plugin` (the `-sources`/`-javadoc` jars Central requires), `maven-gpg-plugin` (signs every artifact; the passphrase comes from `MAVEN_GPG_PASSPHRASE`) and `central-publishing-maven-plugin` (uploads to the Central Portal; server id `central`). An ordinary build attaches no sources or javadoc jar, signs nothing and uploads nothing. It does run the Javadoc tool (the `javadoc` goal, report only, bound to `process-classes`), so a Javadoc error fails `mvn test` and `mvn verify` locally and in the `build` workflow instead of surfacing at release time; pass `-Dmaven.javadoc.skip=true` to skip it for a quick local run. In a multi-module library every module inherits the profile; the publishing plugin is declared once, in the root pom, and uploads the whole reactor as one bundle. The same `mvn deploy -P release` works from a developer machine with the key in the local keyring and the Central token in `~/.m2/settings.xml` under server id `central`.
- **`<version>${revision}</version>`**, with `<revision>` set to `<version>-SNAPSHOT`. Local and PR builds are `0.1.0-SNAPSHOT`; the release version is computed when you publish and is never committed, so `main` needs no version-bump commit. Every build writes the real version into the pom it installs or deploys (`flatten-maven-plugin`), so after a plain `mvn install` another local project can depend on the `0.1.0-SNAPSHOT` modules. Read the released version from the `vX.Y.Z` tag or GitHub Release, not from `pom.xml`.
- **`npx projen release:version`**: prints the next version from the commits since the latest `vX.Y.Z` tag, by the same rules as the other project types: `feat:` and `fix:` release, `!` or a `BREAKING CHANGE:` paragraph on one of them is breaking (major; minor below `1.0.0`), `feat:` is minor (patch below `1.0.0`), `fix:` is patch, the highest commit wins, and `docs:`/`ci:`/`chore:` alone release nothing (the run is a green no-op). With no tag yet it publishes `version` as the first release. `minMajorVersion: 1` makes the next release `1.0.0`. Run it locally to see what a publish would release.
- **`.github/workflows/publish-maven-central.yml`**: manual dispatch, from `main` only, in the `maven-central` environment (add required reviewers there). It computes the version, signs, uploads, then tags `vX.Y.Z` and creates a GitHub Release, in that order, so a failed upload never leaves a tag. Inputs: `version` (release this version instead of the computed one), `dry_run` (build and sign only: upload, tag and release nothing; the way to prove the secrets work) and `auto_publish` (default `true`; `false` leaves the validated bundle in the Central Portal to publish or drop by hand, and prints the tag command instead of tagging). The first release of a new library should use `auto_publish: false`. The signing key and the Central token are GitHub secrets, set up once.

To check the release build without uploading, run `mvn -B verify -P release` with a **throwaway** GPG key in the local keyring and `MAVEN_GPG_PASSPHRASE` set: it produces the jars and an `.asc` for each. Never run `mvn deploy -P release` unless you mean to upload. On Windows, Git for Windows' bundled `gpg` can fail when Maven hands it a Windows-style home directory; use Gpg4win's `gpg` (`-Dgpg.executable=<path>`) or WSL.

The Central publish needs the four secrets in [Required GitHub secrets](#required-github-secrets). `mavenCentralOidc` is gone: Central's Maven publishing has no OIDC option.

### OpenApiContractProject

A repo of OpenAPI specs that publishes everything its consumers build against from one release: the specs as a jar and a Java client to Maven Central, and optionally a TypeScript client to npmjs.com. It is a [`JavaLibraryProject`](#javalibraryproject), so it keeps that type's release: the version computed from the commits, the `release` profile, and the manual `publish-maven-central` workflow.

Scaffold it with the `open_api_contract` type (a new repo gets a sample `specs/example/openapi.yaml`):

```bash
npx projen new --from @xpertss/projen-types open_api_contract --name obeya-api --group-id org.xpertss.obeya --artifact-id obeya-api
```

```typescript
// .projenrc.ts
import { OpenApiContractProject } from '@xpertss/projen-types';

const project = new OpenApiContractProject({
  name: 'obeya-api',
  groupId: 'org.xpertss.obeya',
  artifactId: 'obeya-api',
  description: 'Obeya API contracts',
  url: 'https://github.com/xpertss/obeya-api',
  developers: [{ name: 'Chris Floersch', organization: 'Xpert Software' }],
  specs: [
    // `public` is a Java keyword, so it needs an explicit package.
    { name: 'public', javaPackage: 'org.xpertss.obeya.api.publicapi' },
    { name: 'runner' },   // org.xpertss.obeya.api.runner
    { name: 'job' },
  ],
  typescriptClient: { packageName: '@xpertss/obeya-api-client' },   // omit for Java only
});

project.synth();
```

The layout: `specs/<name>/openapi.yaml` (one folder per spec; without `specs` the type uses every one it finds), `schemas/` for shared components `$ref`'d by the specs, and three generated build units:

- **`api-specs/`** (`<artifactId>-specs`): a jar of `specs/` and `schemas/`, no code. Repos that implement a spec unpack it and generate their server interfaces from it (`OpenApiServerInterfaces`, below). Central requires a javadoc jar for every jar, so the release attaches a placeholder holding a README.
- **`java-client/`** (`<artifactId>-client`): `openapi-generator`'s `java` generator with `library: native` (`java.net.http`, no other HTTP stack) and Jackson 3, one execution per spec. Each spec gets its own packages under its root (`<groupId>.api.<name>` unless `javaPackage` is set): API classes in `<root>.client`, models in `<root>.model`, support classes in `<root>.client.invoker`. A spec name that cannot be a package segment (a keyword such as `public`, or a name with `-`) fails synthesis until you set `javaPackage`. Generated sources stay in `target/`.
- **`ts-client/`** (with `typescriptClient`): an npm workspace of the root `package.json`. Types from `openapi-typescript` plus a typed `openapi-fetch` client, one subpath export per spec (`@xpertss/obeya-api-client/runner` exports the types and `createRunnerClient`). Server-sent events are not wrapped: use `EventSource`. Commit the root `package-lock.json` after `npm install`.

**Each spec's `info.version` is its protocol version.** Pull requests check it:

- `npx projen build` runs Spectral first (`.spectral.yaml`, extending `spectral:oas`; errors fail, warnings do not), then Maven, then the TypeScript build.
- The `contract` job of `build.yml` compares every spec with the same spec at the latest `vX.Y.Z` tag using `oasdiff` (pinned; downloaded and checksum-verified in the job). A breaking change needs a new **major** `info.version`, any other API change a new **minor**. A breaking change also needs a breaking release: the PR title (the squash commit) is `feat!:` or `fix!:`, or a commit already merged since the tag is. `breakingChangeCheck: false` drops that second rule. Run it locally with `npx projen openapi:check` (needs `oasdiff` on `PATH`).

**Releasing** is the `publish-maven-central` workflow, with three changes. After Central has published the release, the same job publishes the TypeScript client to npm with trusted publishing and provenance (no npm secret; the job gets `id-token: write`). Then it tags. The GitHub Release body comes from `npx projen openapi:release-notes`: the commits since the last tag grouped by scope (`feat(runner): ...`), unscoped ones under "Other", then a table of every spec's protocol version. There is no `CHANGELOG.md`. If npm fails after Central succeeded, nothing is tagged and the run says how to finish: re-run with `version: <that version>` and `skip_central: true`, which checks that Central has that version, publishes npm and tags. `dry_run` builds and signs everything and runs `npm publish --dry-run`.

The first version of a new npm package must be published by hand (npm attaches a trusted publisher only to an existing package). Then, on npmjs.com, add the repo's `publish-maven-central.yml` workflow and the `maven-central` environment as the package's trusted publisher.

#### OpenApiServerInterfaces

The implementing side of a contract: on a `JavaSpringBootProject` (or any Maven type), it unpacks the specs jar at `initialize` and generates Spring interfaces for the specs you name into `target/generated-sources/`. Controllers implement the interfaces, so a spec change breaks the compile. The generator is the same pinned version the contract repo's client uses, and the defaults target Spring Boot 4 and Jackson 3 (`useSpringBoot4`, `useJackson3`, `interfaceOnly`, `useTags`). Interfaces go in `<root>.server`, models in `<root>.server.model`, with the same root package rule as the client.

```typescript
// .projenrc.ts
import { JavaSpringBootProject, OpenApiServerInterfaces } from '@xpertss/projen-types';

const project = new JavaSpringBootProject({
  name: 'obeya-server',
  groupId: 'org.xpertss.obeya',
  artifactId: 'obeya-server',
});
project.addDependency('org.springframework.boot/spring-boot-starter-web');

new OpenApiServerInterfaces(project, {
  specsArtifact: 'org.xpertss.obeya/obeya-api-specs@1.0.0',   // managed, so the nightly report shows updates
  specs: ['public', 'runner'],
  packages: { public: 'org.xpertss.obeya.api.publicapi' },
});

project.synth();
```

### JavaSpringBootProject

Spring Boot on Maven, single- or multi-module, **without** Docker, Flyway or a deploy hook. It's [`JavaMavenProject`](#javamavenproject) plus Spring Boot dependency management. Use it for a Spring Boot repo that ships something other than this package's container image, such as a multi-module control plane, or for a Boot app you deploy your own way.

Scaffold it with the `java_spring_boot` type:

```bash
npx projen new --from @xpertss/projen-types java_spring_boot --name obeya --group-id org.xpertss.obeya --artifact-id obeya-parent
```

```typescript
// .projenrc.ts
import { JavaSpringBootProject } from '@xpertss/projen-types';

const project = new JavaSpringBootProject({
  name: 'obeya',
  groupId: 'org.xpertss.obeya',
  artifactId: 'obeya-parent',
  version: '0.1.0-SNAPSHOT',
  javaVersion: '21',
  copyrightOwner: 'Xpert Software',
});

// plain jar modules: shared libraries, clients, tools
const model = project.addModule({ dir: 'obeya-model', artifactId: 'obeya-model' });
const client = project.addModule({ dir: 'obeya-api-client', artifactId: 'obeya-api-client' });
client.addModuleDependency(model);

// a Spring Boot application module, repackaged into an executable jar
const server = project.addSpringBootModule({ dir: 'obeya-server', artifactId: 'obeya-server' });
server.addModuleDependency(model);
server.addDependency('org.springframework.boot/spring-boot-starter-web');      // versionless: Boot's BOM manages it
server.addTestDependency('org.springframework.boot/spring-boot-starter-test');

project.addBom('org.testcontainers/testcontainers-bom@1.21.3');

project.synth();
```

You get everything from [`JavaMavenProject`](#javamavenproject), plus:

- `spring-boot-dependencies` imported as the **first** BOM, so starters and every library Boot manages (JUnit included) are added without a version. `springBootVersion` sets it; the default is the newest release of the line that supports `javaVersion` (see [Java version support](#java-version-support)).
- `spring-boot-maven-plugin`, versioned in `<pluginManagement>`:
  - In a **single-module** project the root jar is repackaged into an executable jar.
  - In a **multi-module** project only modules added with `addSpringBootModule()` are repackaged; `addModule()` modules stay plain jars.
  - A repackaged module needs its `@SpringBootApplication` class before `mvn verify` passes, because `repackage` fails with `Unable to find main class` until one exists. Add a module as a plain `addModule()` while it's still empty.
- failsafe configured to run integration tests against the compiled classes rather than the repackaged jar (as `spring-boot-starter-parent` does).
- no starters, no Docker, no Flyway, no CDK. Add the starters you need with `addDependency`.

### JavaServiceProject

A Spring Boot service that publishes a Docker image and can trigger deploys in a companion CDK repo. It is [`JavaSpringBootProject`](#javaspringbootproject) plus Docker, Flyway and a deploy hook. It is **single-module**, because the Docker build, the migrations and the deploy hook all assume one deployable at the repo root; `addModule()` fails and points you to `JavaSpringBootProject`.

Scaffold it with the `java_service` type:

```bash
npx projen new --from @xpertss/projen-types java_service --name stream-processor --group-id org.xpertss --artifact-id stream-processor
```

```typescript
// .projenrc.ts
import { JavaServiceProject } from '@xpertss/projen-types';

const project = new JavaServiceProject({
  name: 'stream-processor',
  groupId: 'org.xpertss',
  artifactId: 'stream-processor',
  dockerRegistry: 'docker.io/xpertss',
  cdkDeployTargetRepo: 'xpertss/stream-infra',
  environments: ['dev', { name: 'prod', requiresApproval: true }],
});

project.synth();
```

You get everything from [`JavaSpringBootProject`](#javaspringbootproject) (and so from `JavaMavenProject`), plus:

- `spring-boot-starter-web` added to the pom (versionless; Boot's BOM manages it).
- `.github/workflows/publish-docker.yml` - manual dispatch: `mvn -B package`, then `docker build` and `docker push` of `<dockerRegistry>/<name>:<sha>`, logged in with the `DOCKER_USERNAME` / `DOCKER_PASSWORD` secrets. `dockerRegistry` includes the namespace (`docker.io/acme`); without one the image goes to the `DOCKER_USERNAME` account on Docker Hub. The `Dockerfile` at the repo root is yours to write; none is generated. For ghcr.io, add `GhcrImagePublish` instead: it also scans, signs and attests the image.
- Flyway wiring when `useFlyway` (default `true`): `flyway-core` (versionless, so it matches what Boot's Flyway auto-configuration expects), `flyway-maven-plugin` pinned for the Java line, and `src/main/resources/db/migration/V1__init.sql`, a [starter file](#starter-files) that is then yours to edit.
- `.github/workflows/deploy-cdk.yml` (the `CdkDeployHook`, generated by default) - manual dispatch with an environment selector; each job sends a `workflow_dispatch` to `deploy.yml` on `main` in the companion `cdkDeployTargetRepo` (a `CdkInfraProject`/`CdkAppProject` repo). It sends no inputs: that workflow deploys every stack, so the selected environment only picks which `requiresApproval` gate guards the dispatch on this side. With no `cdkDeployTargetRepo` set, the workflow is still generated but each job's only step fails with instructions - it is dispatch-only, so that lands on whoever tries to deploy rather than on every PR. Turn the workflow off entirely with `cdkDeployHook: false`. `environments` defaults to `['prod']`.

### JavaAppProject

A GUI/TUI/CLI Java application published to GitHub Packages only - no Maven Central, no Docker, no CDK deploy hook.

Scaffold it with the `java_app` type:

```bash
npx projen new --from @xpertss/projen-types java_app --name studio-cli --group-id org.xpertss --artifact-id studio-cli
```

```typescript
// .projenrc.ts
import { JavaAppProject } from '@xpertss/projen-types';

const project = new JavaAppProject({
  name: 'studio-cli',
  groupId: 'org.xpertss',
  artifactId: 'studio-cli',
  ghPackagesRegistry: 'https://maven.pkg.github.com/xpertss/studio-cli',
});

project.synth();
```

You get everything from [`JavaMavenProject`](#javamavenproject) (modules included), plus `.github/workflows/publish-ghpackages.yml` - manual dispatch running `mvn -B deploy -DaltDeploymentRepository=github::<registry>`, authenticated with the job's `GITHUB_TOKEN`. `ghPackagesRegistry` defaults to `https://maven.pkg.github.com/<owner>/<repo>` of the repo the workflow runs in. GitHub Packages refuses a release version it already has, so raise `version` before publishing again.

### GitHubActionProject

A reusable GitHub Action or Workflow. This example scaffolds an action that stages a folder and, only if it changed, commits and pushes it.

Scaffold it with the `git_hub_action` type:

```bash
npx projen new --from @xpertss/projen-types git_hub_action --name auto-commit --sonar-host-url https://sonarcloud.io
```

```typescript
// .projenrc.ts
import { GitHubActionProject } from '@xpertss/projen-types';

const project = new GitHubActionProject({
  name: 'auto-commit',
  description: 'Stage a folder and, only if it changed, commit and push it',
  sonarHostUrl: 'https://sonarcloud.io',       // optional - set it to add sonar.yml (see SonarCloud)
  sonarOrganization: 'xpertss',                 // default - your SonarCloud org key
  dogfood: {
    // Two scenario steps: the "changed" path and the "no-op" path are both
    // load-bearing behavior for this action (a double-commit or a
    // push-when-empty bug is the failure mode a hand-rolled inline-shell
    // alternative is most likely to introduce).
    scenario: [
      {
        name: 'Changed path',
        fixtureSteps: [
          'echo "$(date -u +%Y%m%dT%H%M%SZ)" >> test/fixtures/dogfood-state.txt',
        ],
        inputs: {
          commit_message: 'test: dogfood',
          branches: 'test/dogfood',
        },
        assertions: [
          // step id defaults to a slug of `name` - here "changed-path-0"
          '[ "${{ steps.changed-path-0.outputs.committed }}" = "true" ]',
        ],
      },
      {
        // No fixture change this time - nothing new to commit.
        name: 'No-op path',
        id: 'no-op-check',            // pin an explicit id instead of relying on the default slug
        inputs: {
          commit_message: 'test: dogfood',
          branches: 'test/dogfood',
        },
        assertions: [
          '[ "${{ steps.no-op-check.outputs.committed }}" = "false" ]',
        ],
      },
    ],
    cleanup: [
      'git push origin --delete test/dogfood || true',
    ],
  },
});

project.synth();
```

You get:

- `action.yml` and `auto-commit.sh` are hand-written - this type only lints their content via `build.yml`'s shellcheck/yamllint/actionlint checks.
- `.github/workflows/build.yml` - lint gate: `apt`-installed shellcheck/yamllint plus a pinned, SHA-256-verified `actionlint` release binary. Runs on `pull_request` (and `workflow_dispatch`) only - the release path runs the same lint task inside its `release` job before tagging, so push-to-`main` runs would be a duplicate (alongside `sonar.yml` when Sonar is enabled).
- `.github/workflows/test-dogfood.yml` - runs the `dogfood.scenario` steps above against this repo's own `action.yml` (via `uses: ./`), then the shared `cleanup`, on `workflow_dispatch`, every `pull_request`, and nightly. Omit `dogfood` and the workflow still exists, with one step that fails on every PR until you declare a scenario: a dogfood may be missing loudly, never silently. A *partial* `dogfood` (a scenario with no cleanup) is a synth error.
- `.github/workflows/sonar.yml` - SonarCloud scan via the Scanner CLI (the quality gate blocks the PR), scanning `action.yml`/`.github/workflows/**`/`**/*.sh` explicitly. Opt-in: generated only when `sonarHostUrl` is set (see [SonarCloud (opt-in)](#sonarcloud-opt-in)).
- `.github/workflows/release.yml` - `feat:`/`fix:` commits on `main` bump the version, tag `vX.Y.Z`, and create a GitHub Release.
- `.github/workflows/projen-drift-check.yml` and `workflow-change-notice.yml` - drift detection and a change notice, always included.
- `package.json` (**private**, version source only), `.yamllint`, `LICENSE` (MIT by default), and a `README.md` template - all regenerated by `npx projen`.

Needs no secret for core projen's own automation - the action types emit no dependency-upgrade PR or self-mutation push, and the drift check's PR comment runs on the default `GITHUB_TOKEN` - and `SONAR_TOKEN` only when Sonar is enabled (see [SonarCloud (opt-in)](#sonarcloud-opt-in)). Onboard a brand-new action repo by running the `projen new` command above first (see [Getting started](#getting-started)), then replace the generated `.projenrc.ts` with the one above and run `npx projen`, then hand-write `action.yml`/`auto-commit.sh`/`test/fixtures/`. If you wrote the `.projenrc.ts` before running `projen new`, see [Starting from an existing `.projenrc.ts`](#starting-from-an-existing-projenrcts).

### ContainerImageProject

A repo of container images and nothing else, for example the base image that CI jobs run in. Each image is a `GhcrImagePublish` (see [Container images](#container-images)), and every image in the repo shares one version.

Scaffold it with the `container_image` type:

```bash
npx projen new --from @xpertss/projen-types container_image --name job-images
```

```typescript
// .projenrc.ts
import { ContainerImageProject } from '@xpertss/projen-types';

const project = new ContainerImageProject({
  name: 'job-images',
  images: [
    { imageName: 'job-base', smokeTest: ['git --version', 'node --version'] },
    { imageName: 'job-java', containerfile: 'java/Containerfile', context: 'java', smokeTest: ['java -version'] },
  ],
  rebuildSchedule: '0 6 * * 1',  // the default: Mondays 06:00 UTC
});

project.synth();
```

Without `images` the project has one image, named after the project. `projen new` writes a sample `Containerfile` on UBI 10 minimal, which you then own.

- **`release.yml`**, manual, `main` only, in the `release` environment. It computes the version from the commits like `DeployableRelease`, then builds, scans, pushes, signs and attests each image, and creates the tag and the GitHub Release. A release is a **full release by default** here (`prerelease` input).
- **`rebuild.yml`**, weekly and manual. It checks out the latest release tag, not `main`, rebuilds each image from it with `--pull` to pick up base-image fixes, and pushes it as `<version>-<yyyymmdd>`. The `<version>` tag never moves. A rebuild pushes even when the scan finds a fixable critical, because the old image has that critical too. A separate `scan` job then scans the pushed image and fails, so the problem is reported. Before the first release, the rebuild does nothing.
- **`image.yml`** and **`reject-release.yml`**, as for any `GhcrImagePublish` and `DeployableRelease`.

Needs no secret. Set up the `release` environment with required reviewers and a deployment-branch rule of `main` only.

### DnfRepositorySiteProject

A DNF repository for Rocky Linux and RHEL 9 and 10, on GitHub Pages, for the RPMs that other repos release with `DeployableRelease`. The RPMs stay on those repos' GitHub Releases: the site holds only the signed repository metadata, and each package's location in it is its Release download URL.

Scaffold it with the `dnf_repository_site` type:

```bash
npx projen new --from @xpertss/projen-types dnf_repository_site --name acme-packages --key-name RPM-GPG-KEY-acme
```

```typescript
// .projenrc.ts
import { DnfRepositorySiteProject } from '@xpertss/projen-types';

const project = new DnfRepositorySiteProject({
  name: 'acme-packages',
  keyName: 'RPM-GPG-KEY-acme',            // the public release key, committed at the repo root
  sources: [
    { repo: 'acme/acme-server' },
    { repo: 'acme/acme-cli', packages: ['acme-cli'] },  // only these RPM names
  ],
  // RPMs this repo builds and releases itself, here a meta package.
  localPackages: [{
    name: 'acme',
    summary: 'Acme, everything',
    description: 'Installs the Acme server and CLI.',
    requires: ['acme-server', 'acme-cli'],
  }],
  keep: 5,                                // the default; at least 2
});

project.synth();
```

The site lists every source's releases in two channels: **`stable`** at the root (full releases) and **`testing`** at `testing/` (full releases and pre-releases). Each keeps the newest `keep` releases of each package and dist, ordered by their `vX.Y.Z` tags. A release titled `[REJECTED] ...` (from `reject-release.yml`) and a draft are in no channel. `channels`, `dists` (`el9`, `el10`) and `arches` (`x86_64`, `noarch`) change that. `noarch` packages are listed under every other arch.

```text
<site>/RPM-GPG-KEY-acme    install.sh
<site>/el9/x86_64/repodata/          <site>/testing/el9/x86_64/repodata/
<site>/el10/x86_64/repodata/         <site>/testing/el10/x86_64/repodata/
```

- **Tasks.** `npx projen site` rebuilds the whole site locally, signed with a throwaway key: `site:plan` reads the sources' Releases (`GH_TOKEN`), `site:fetch` downloads the selected RPMs, `site:build` checks each one with `rpm -K` against the committed key and writes the metadata with `createrepo_c` (pinned, in a Rocky container), `site:sign` signs each `repomd.xml`, and `site:verify` checks the channel rules and installs the newest of each package from each channel in clean Rocky 9 and 10 containers with `gpgcheck=1` and `repo_gpgcheck=1`. They need Docker or Podman (`RPM_CONTAINER_RUNTIME` picks one). Everything goes to `dist/dnf-site/`.
- **`rebuild-index.yml`** runs those steps with the real key and deploys the site with the Pages artifact (`actions/deploy-pages`); nothing generated is committed. It starts on a source's `repository_dispatch` (`dispatchEventType`, default `package-release`), by hand, and on a push to `main` that changes the site files, the key or the options. With `localPackages`, this repo's own release and rejection runs and promotions start it too. Every run rebuilds everything from the Releases API, so a missed dispatch is fixed by one manual run. Runs are serialized.
- **`site.yml`** runs the same rebuild on pull requests, signed with a throwaway key, and deploys nothing.
- **`install.sh`** is written once as a sample, then is the repo's own: set `SITE_URL` in it. `curl -fsSL <site>/install.sh | sudo sh -s -- --channel testing` adds the repository and imports the key. `siteFiles` lists the files published at the site root.

Setup, once: set Pages to deploy from **GitHub Actions**, commit the public key (`gpg --armor --export`), and give the `github-pages` environment a `main`-only branch rule and the signing secrets (see [Required GitHub secrets](#required-github-secrets)). Each source sets `indexRepo` to this repo, and the `release-dispatch` App must be installed on it with **Contents: write**. The sources must be public, or readable by the token in `sourceTokenSecret`.

### VueViteAppProject

A Vue 3 single-page app built with Vite, in **TypeScript only**. Its built assets are published to npmjs.com, for example for a server that bundles one pinned version.

Scaffold it with the `vue_vite_app` type:

```bash
npx projen new --from @xpertss/projen-types vue_vite_app --name @acme/web
```

```typescript
// .projenrc.ts
import { VueViteAppProject } from '@xpertss/projen-types';

const project = new VueViteAppProject({
  name: '@acme/web',
  description: 'The Acme web app',
  repositoryUrl: 'https://github.com/acme/web',     // the default for this name
  deps: ['marked@^18.0.0'],
  devProxy: { '/api': 'http://localhost:8080' },    // the default
  vendorDirs: ['vendor/widgets'],                   // code taken over from another project
});

project.synth();
```

`vueRouter` and `pinia` are on by default. `pathAlias` (default `{ '@': 'src' }`) sets the import aliases of TypeScript and Vite together.

- **Tasks.** `npx projen dev` starts the dev server. `npx projen build` checks for JavaScript files, type-checks (`typecheck`), lints (`lint`; `npx projen lint --fix` repairs), builds into `dist/`, and runs the Vitest tests in jsdom with a coverage report. Tests are `*.test.ts` files in a `__tests__` directory.
- **Generated and your own.** `vite.base.mts`, `eslint.base.mts`, `env.d.ts` and the `tsconfig` files are generated. `vite.config.mts` and `eslint.config.mts` extend them; those two, `index.html` and the sample app in `src/` are written once and are yours. The configs are `.mts` because `package.json` has no `"type": "module"`, which the projenrc runner does not support.
- **TypeScript only.** `allowJs` is off, `<script>` needs `lang="ts"`, `any` is an error, and any `.js`, `.mjs`, `.cjs` or `.jsx` file fails the build. That includes `vendorDirs`, which are free only of the formatting, naming and style rules.
- **`release.yml`** runs on every push to `main`. With a `feat:` or `fix:` commit since the last tag it publishes the new version, tags it and creates a GitHub Release; otherwise it publishes nothing. The package holds `dist/`, `package.json`, `LICENSE` and `README.md`. Versions stay below 1.0.0 until you set `minMajorVersion`.

Setup, once: npm attaches a trusted publisher only to an existing package, so publish `0.0.0` by hand (`npx projen build`, then `npm publish`) and push the tag `v0.0.0` on that commit, so that the first release is a new version. Then, on npmjs.com, add the repo's `release.yml` workflow and the `npm` environment as the package's trusted publisher. Give the `npm` environment a deployment-branch rule of `main` only. No token is stored. Do this before the first `feat:` or `fix:` reaches `main`.

## Java version support

`javaVersion` picks the Java line a Java project targets. It defaults to `21`; the supported lines are `17`, `21` and `25`, and any other value fails the synth with that list. **Nothing in the generated build is hard-coded to one Java line.** Everything that depends on it comes from one table in this package, grouped by line:

| | `17` | `21` | `25` |
| --- | --- | --- | --- |
| Compiler level | `maven.compiler.release` = `17` | `release` = `21` | `release` = `25` |
| Enforcer `requireJavaVersion` | `[17,)` | `[21,)` | `[25,)` |
| JUnit (`junit-bom`) | 6.1.3 | 6.1.3 | 6.1.3 |
| Default Spring Boot (`JavaSpringBootProject`) | 4.1.1 | 4.1.1 | 4.1.1 |
| `flyway-maven-plugin` (`JavaServiceProject`) | 13.9.0 | 13.9.0 | 13.9.0 |
| CI JDK (`actions/setup-java` `java-version`) | `17` | `21` | `25` |

Maven plugins (the same on every line, because all of them run on every supported JDK): `maven-compiler-plugin` 3.16.0, `maven-surefire-plugin`/`maven-failsafe-plugin` 3.6.0, `maven-jar-plugin` 3.5.1, `maven-enforcer-plugin` 3.6.3, `maven-source-plugin` 3.4.0 and `maven-javadoc-plugin` 3.12.0 (library only), `versions-maven-plugin` 2.22.0 (the `upgrade` report).

**The enforcer.** `maven-enforcer-plugin` fails the build at the start when the JDK or Maven running it is older than the project needs. Without it you get confusing compiler errors later, or a jar built for the wrong runtime. Its Java rule always follows `javaVersion`. The Maven rule defaults to `[3.9,)`; change it with `minMavenVersion`, or drop the plugin entirely with `enforcer: false`. CI installs the matching JDK through `setup-java`, so the rule only fires on a developer machine with the wrong JDK.
**Overriding a version.** `pluginVersions` replaces any default in the table, keyed by `groupId/artifactId`, with an exact version:

```typescript
new JavaMavenProject({
  name: 'svc',
  groupId: 'org.xpertss',
  artifactId: 'svc',
  pluginVersions: {
    'org.apache.maven.plugins/maven-surefire-plugin': '3.5.6',
    'org.junit/junit-bom': '5.14.4',
  },
});
```

`project.pinnedVersion('org.apache.maven.plugins/maven-surefire-plugin')` returns the version in effect, for reuse in your own plugin config.

**New Java lines** are one new row in this package's version table and a release. Until a line is listed, `javaVersion` rejects it rather than guessing.

## Adding CI jobs to a Java project

`build.yml` is exposed as `project.buildVerifyWorkflow`, so jobs are added through projen's `addJob` rather than `addOverride`. `project.ciSetupSteps` holds the steps every Maven job here needs: pinned Node, `npm ci`, and the project's JDK with a Maven cache. Every job in `build.yml` can then be made a required check on `main`.

```typescript
import { github } from 'projen';

project.buildVerifyWorkflow.addJob('integration', {
  name: 'Container integration tests',
  runsOn: ['self-hosted', 'linux', 'fedora', 'podman'],
  permissions: { contents: github.workflows.JobPermission.READ },
  steps: [
    { name: 'Checkout', uses: 'actions/checkout@v7' },
    ...project.ciSetupSteps,
    { name: 'Integration tests', run: 'mvn -B verify -Pcontainer-its' },
  ],
});
```

## Packaging deployables

Two components turn a deployable into signed RPMs for Rocky Linux and RHEL 9 and 10 (`el9`, `el10`), released on GitHub Releases. They attach to any Java type except `JavaLibraryProject`, and to any other GitHub project.

- **`RpmPackage`**: one per RPM. projen writes the spec to `packaging/rpm/<name>.spec`, so reviewers see the real spec in the diff. The options cover the header, files (`%config(noreplace)` included), owned directories, systemd system and user units (with the standard `%systemd_*` macros, and lingering for a user unit's `user`), a `sysusers.d` file, Podman Quadlet files (installed in `/usr/share/containers/systemd/`), and `scriptlets` text for anything else. `specFile` uses a hand-written spec as-is.
- **`DeployableRelease`**: the release, added once per repo. It collects every `RpmPackage`.

```typescript
// .projenrc.ts
import { DeployableRelease, JavaSpringBootProject, RpmConfig, RpmPackage } from '@xpertss/projen-types';

const project = new JavaSpringBootProject({
  name: 'acme-server',
  groupId: 'com.example.acme',
  artifactId: 'acme-server',
});
project.addDependency('org.springframework.boot/spring-boot-starter-web');

// Two forms of the same server. Each provides acme-server-form and conflicts
// with it, so a host has exactly one of them.
new RpmPackage(project, {
  name: 'acme-server',
  summary: 'Acme server as a systemd service',
  description: 'The Acme server, run by systemd as the acme user.',
  requires: ['java-21-openjdk-headless'],
  provides: ['acme-server-form'],
  conflicts: ['acme-server-form'],
  sysusers: 'packaging/acme.sysusers',
  files: [
    { source: 'target/acme-server-*.jar', dest: '/usr/share/acme/acme-server.jar' },
    { source: 'packaging/acme.conf', dest: '/etc/acme/acme.conf', mode: '0640', config: RpmConfig.NOREPLACE },
  ],
  directories: [
    { path: '/etc/acme' },
    { path: '/usr/share/acme' },
    { path: '/var/lib/acme', owner: 'acme', mode: '0750' },
  ],
  systemdUnits: [{ file: 'packaging/acme-server.service' }],
});
new RpmPackage(project, {
  name: 'acme-server-container',
  summary: 'Acme server as a Podman Quadlet',
  description: 'The Acme server, run by Podman from its container image.',
  requires: ['podman'],
  provides: ['acme-server-form'],
  conflicts: ['acme-server-form'],
  quadlets: ['packaging/acme-server.container'],
});

new DeployableRelease(project, { indexRepo: 'acme/acme-packages' });

project.synth();
```

What you get:

- **Tasks.** `npx projen rpm` builds what the RPMs package (`mvn package` on a Maven project), then each RPM for each dist in a Rocky Linux container pinned by digest, then runs `rpmlint` (pinned; no errors allowed). `npx projen rpm:install-test` installs each RPM into a clean container with `dnf` and runs `rpm -V`. Both take `--dist el9`. They need Docker or Podman (`RPM_CONTAINER_RUNTIME` picks one). The RPMs go to `dist/rpm/<dist>/<arch>/`.
- **`rpm.yml`** on pull requests: one job per dist that builds, lints and install-tests the RPMs (unsigned) and keeps them as an artifact for 7 days.
- **`release.yml`**, manual, `main` only, in the `release` environment. It computes the version from the commits exactly like `JavaLibraryProject` (`version`, `minMajorVersion`, the `version` input), refuses a version whose tag or published Release exists, builds with that version (`versions:set`, not committed), builds and signs the RPMs, checks them with `rpm -K`, and creates the tag and the GitHub Release with the RPMs and `SHA256SUMS`. Releases are **pre-releases by default** (`prerelease` input): you promote a candidate by marking it a full release in GitHub. `dry_run` builds and signs, then keeps the RPMs as an artifact and publishes nothing.
- **`reject-release.yml`**, manual: marks a pre-release rejected (title `[REJECTED] <version>`, the reason appended to the notes). A full release cannot be rejected; ship the next version instead. A version is never reused.
- **`release-promoted.yml`**, with `indexRepo` only: runs when a Release is marked a full release or deleted, and builds nothing.

With `indexRepo` set (usually a [DnfRepositorySiteProject](#dnfrepositorysiteproject)), the release, promotion, deletion and rejection each send that repo a `repository_dispatch` (`event_type` `package-release`, or `dispatchEventType`; payload `repo`, `tag`, `prerelease`, `action`). The token comes from a GitHub App installed only on the index repo with **Contents: write**. A failed dispatch warns and does not fail the run, because the Release is already published; rebuild the index by hand.

Set up the `release` environment in each repo that releases: required reviewers, a deployment-branch rule of `main` only, and the signing secrets `RPM_GPG_PRIVATE_KEY` (ASCII-armored) and `RPM_GPG_PASSPHRASE`. Keep them as environment secrets, not organization secrets, so only an approved release job can read them.

### Native executables

`GraalVmNativeImage` builds a Java command-line program into one native executable with GraalVM Community Edition. By default it is **fully static** (musl), so it runs in any x86_64 Linux container, even an empty one, with no JVM and no C library. Add it to a single-module Java project; `RpmPackage` and `DeployableRelease` pick it up:

```typescript
// .projenrc.ts
import { DeployableRelease, GraalVmNativeImage, JavaMavenProject, RpmBuildArch, RpmPackage } from '@xpertss/projen-types';

const project = new JavaMavenProject({
  name: 'acme-cli',
  groupId: 'com.example.acme',
  artifactId: 'acme-cli',
});
project.addDependency('info.picocli/picocli@4.7.7');

new GraalVmNativeImage(project, {
  mainClass: 'com.example.acme.Main',
  imageName: 'acme',
});
new RpmPackage(project, {
  name: 'acme-cli',
  summary: 'Acme command line',
  description: 'The acme command-line client.',
  buildArch: RpmBuildArch.X86_64,
  files: [{ source: 'dist/native/acme-linux-x86_64', dest: '/usr/bin/acme', mode: '0755' }],
});
new DeployableRelease(project);

project.synth();
```

- **Tasks.** `npx projen native` packages the jar with Maven on the project's own JDK, then runs `native-image` in GraalVM's container, pinned by digest, so you install no GraalVM. The result is `dist/native/<imageName>-linux-<arch>`. `npx projen native:smoke` runs it with `smokeTest` (default `--version`) in an empty image. They need Docker or Podman (`NATIVE_CONTAINER_RUNTIME` picks one). On an Arm machine the x86_64 build is emulated and takes many times longer; leave it to the pull request.
- **`native.yml`** on pull requests builds and smoke-tests it, and keeps it as an artifact for 7 days. Make it a required check.
- **The release** attaches the executable, its cosign bundle (`.sigstore.json`) and a build provenance attestation; one `SHA256SUMS` covers it and the RPMs. The RPM holds the same file byte for byte: a package with `buildArch: X86_64` is not stripped. Check a download with `gh attestation verify acme-linux-x86_64 --repo <owner>/<repo>`.
- **Java version.** Every `javaVersion` is built with the GraalVM 25 container, because GraalVM's community images for Java 21 stopped in January 2024. Your code still compiles at its own level; the executable contains the Java 25 class library.
- **Reflection.** Code reached only by reflection must be declared, or it fails when it runs. picocli commands are covered by `picocli-codegen` (`picocli: false` turns it off). Libraries are covered when GraalVM's reachability metadata repository knows them. Declare the rest, such as your own classes that Jackson reads, in `src/main/resources/META-INF/native-image/<groupId>/<artifactId>/reachability-metadata.json`, and give `smokeTest` a command that uses them.
- **`linkage`**: `MOSTLY_STATIC` or `DYNAMIC` need glibc 2.34 or later (Enterprise Linux 9) where they run, and are the only choices for `aarch64`, which `DeployableRelease` does not release.

### Container images

**`GhcrImagePublish`** adds one container image to a project, built from a Containerfile and pushed to `ghcr.io/<owner>/<imageName>`. With a `DeployableRelease`, the release builds the image after the RPMs, pushes it before it creates the Release, and lists each image and its digest in the Release notes. A project can have images and no RPMs.

```typescript
// .projenrc.ts, continuing the example above
import { GhcrImagePublish } from '@xpertss/projen-types';

new GhcrImagePublish(project, {
  imageName: 'acme-server',
  containerfile: 'packaging/Containerfile', // default Containerfile
  context: '.',                             // default .
  platforms: ['linux/amd64'],               // the default; exactly one, linux/amd64 or linux/arm64
  smokeTest: ['java -version'],             // each run in the built image with /bin/sh -c
  buildArgs: { JAVA_RELEASE: '21' },        // VERSION is always passed, set to the release version
});
```

- **Tasks.** `npx projen image` builds what the image packages (`mvn package` on a Maven project), builds each image and runs its smoke tests. `image:build`, `image:smoke` and `image:scan` take `--image <name>`. The build uses Buildah, else Podman, else Docker (`IMAGE_BUILDER` picks one), and saves the image in `dist/images/` (an OCI layout directory; a `docker save` tar with Docker). Publishing needs Buildah or Podman.
- **`image.yml`** on pull requests: one job per image that builds, smoke-tests and scans it with Trivy (pinned). It uploads the scan to code scanning and fails on nothing the scan finds. It pushes nothing.
- **In the release**, a version whose image tag already exists is refused before anything is built. Each image is built with `--pull`, smoke-tested and scanned, and a **fixable critical** vulnerability fails the release. The image is then pushed by digest first, and its version tag is added only once an anonymous pull of that digest works. Last, it is signed with cosign (keyless, from the job's OIDC identity) and given a build-provenance attestation. The tags are `<version>` and `sha-<commit>`. No `latest` tag is pushed: deploy a version, or a digest. `dry_run` builds, smoke-tests and scans, and pushes nothing.
- **Vulnerability exceptions** go in `.trivyignore.yaml` at the repo root (Trivy's YAML ignore file). Give each one a `statement` and an `expired_at` date, so that it lapses instead of living forever.

A new GHCR package is **private**. The first release pushes the digest and then fails with "make the package public": change the package's visibility in GitHub, then run the release again. Nothing is tagged until then.

## Common options

CDK project types (`CdkInfraProjectOptions` / `CdkAppProjectOptions`):

| Option | Default | Description |
| --- | --- | --- |
| `name` | - (required) | Project name; must match `package.json` |
| `cdkVersion` | `2.273.0` | AWS CDK version |
| `cdkVersionPinning` | `false` | Pin `aws-cdk-lib` to exactly `cdkVersion` instead of `^cdkVersion` |
| `deps` / `devDeps` | - | Runtime / build dependencies as `name@version`; give an exact version to pin |
| `context` | - | Extra `cdk.json` context, read with `node.tryGetContext()` |
| `projenCredentials` | `builder` GitHub App (secrets `PROJEN_APP_ID` / `PROJEN_APP_PRIVATE_KEY`) | How core projen's own automation (dependency-upgrade PR) authenticates to GitHub; pass a different App or a PAT to override |
| `licensed` | `true` | Write a `LICENSE` |
| `license` | `MIT` | SPDX identifier for the `LICENSE` |
| `copyrightOwner` / `copyrightPeriod` | `Xpert Software` / current year | Named in the `LICENSE` |
| `publishCodeIndex` | `true` | Generate the code index (`codeindex` task + `codeindex.yml`, committing `.xss/index.scip` to `main`) and add `@sourcegraph/scip-typescript` as a dev dependency; from `CommonCodeOptions` |
| `ecrEcs` | - | `EcrEcsOptions` - `enabled`, `externalImageSource` (default `true`) |
| `edgeResources` | - | Subset of `cloudfront`, `route53`, `apigateway`, `cognito`, `sqs` |
| `database` | - (app only) | `DatabaseOptions` - `engine` (`postgres`/`mysql`/`dynamodb`, default `postgres`), `migrationTool` |
| `appEntryPoint` | `src/app.ts` (app only) | Path of the generated application entrypoint |

Java project types (`JavaMavenProjectOptions` and everything built on it - `JavaLibraryProjectOptions`, `JavaAppProjectOptions`, `JavaSpringBootProjectOptions`, `JavaServiceProjectOptions`):

| Option | Default | Description |
| --- | --- | --- |
| `name` | - (required) | Project name |
| `groupId` | - (required) | Maven group id |
| `artifactId` | - (required) | Maven artifact id (of the reactor parent, in a multi-module project) |
| `version` | `0.1.0` | Maven version; must be exact |
| `description` / `url` | - (required for `JavaLibraryProject`) | Written to the root pom; on a library `url` must be the GitHub repository, from which `<scm>` is derived |
| `developers` | - (`JavaLibraryProject`, required) | The pom's `<developers>`: `{ name, url?, organization? }` |
| `minMajorVersion` | - (`JavaLibraryProject` only) | Lowest major a release gets: a computed version below it becomes `<minMajorVersion>.0.0` (set `1` to leave `0.x`) |
| `javaVersion` | `21` | Java line: `17`, `21`, `25` - see [Java version support](#java-version-support) |
| `javaDistribution` | `temurin` | `actions/setup-java` distribution for CI |
| `packaging` | `jar` | Root packaging while the project has no modules; a project with modules is always `pom` |
| `sample` | `false` | Starter `Main` + test under the `groupId` package (single-module only) |
| `enforcer` | `true` | `maven-enforcer-plugin` with Maven and Java version rules |
| `minMavenVersion` | `3.9` | The enforcer's `requireMavenVersion` minimum |
| `pluginVersions` | - | Exact-version overrides for this package's defaults, keyed by `groupId/artifactId` |
| `licensed` | `true` | Write a `LICENSE` |
| `license` | `MIT` | SPDX identifier for the `LICENSE` |
| `copyrightOwner` / `copyrightPeriod` | `Xpert Software` / current year | Named in the `LICENSE` |
| `editorconfig` | `true` | Write a projen-managed `.editorconfig` (also on the CDK and action types) |
| `upgradeWorkflow` | `true` | Generate the nightly update report (`upgrade.yml`) |
| `publishCodeIndex` | `true` | Generate the code index (`codeindex` task + `codeindex.yml`, the `scip` pom profile, committing `.xss/index.scip` to `main`); from `CommonCodeOptions` |
| Sonar options | - | `sonarHostUrl`, `sonarOrganization`, `sonarTokenSecret`, `sonarPullRequestGate`, `sonarProjectKey` - SonarCloud is opt-in; see [SonarCloud (opt-in)](#sonarcloud-opt-in) |
| `projenCredentials` | `builder` GitHub App (secrets `PROJEN_APP_ID` / `PROJEN_APP_PRIVATE_KEY`) | How core projen's own automation authenticates to GitHub; pass a different App or a PAT to override |
| `springBootVersion` | newest Boot for `javaVersion` (Spring Boot types only) | Exact Spring Boot version: the BOM and `spring-boot-maven-plugin` |
| `cdkDeployTargetRepo` | - (service only; `deploy-cdk.yml` fails until set) | Companion CDK repo (`owner/repo`) whose `deploy.yml` the deploy hook dispatches |
| `cdkDeployHook` | `true` (service only) | Whether to generate `deploy-cdk.yml` at all |
| `dockerRegistry` | `docker.io/<DOCKER_USERNAME>` (service only) | Registry and namespace the Docker image is pushed to |
| `useFlyway` | `true` (service only) | Flyway plugin/dependency + `V1__init.sql` |

With the default MIT license, the generated `LICENSE` looks like:

```
MIT License

Copyright (c) 2024-2026 Xpert Software

Permission is hereby granted, ...
```

The header line (`MIT License`) is specific to the license type — an `Apache-2.0` project would instead show `Apache-2.0`.

Override the license type and copyright fields:

```typescript
new JavaMavenProject({
  name: 'my-lib',
  groupId: 'org.xpertss',
  artifactId: 'my-lib',
  license: 'Apache-2.0',            // any SPDX id projen ships a template for
  copyrightOwner: 'Xpert Software',
  copyrightPeriod: '2024-2026',
});
```

`EnvironmentOptions` for `JavaServiceProject`'s `deploy-cdk.yml` environment selector:

```text
interface EnvironmentOptions {
  readonly name: string;              // e.g. "dev", "stage", "prod"
  readonly accountId?: string;        // not used by the generated workflows
  readonly region?: string;           // not used by the generated workflows
  readonly requiresApproval?: boolean; // GitHub Environment approval gate (default false)
}
```

Plain strings (`'dev'`) are shorthand for `{ name: 'dev' }`.

`GitHubActionProjectOptions`:

| Option | Default | Description |
| --- | --- | --- |
| `name` | - (required) | Project name |
| `description` | - | One-line description; used in the default README template and recorded in the private `package.json` |
| Sonar options | - | `sonarHostUrl`, `sonarOrganization`, `sonarTokenSecret`, `sonarPullRequestGate`, `sonarProjectKey` - SonarCloud is opt-in; see [SonarCloud (opt-in)](#sonarcloud-opt-in) |
| `dogfood` | - (a `test-dogfood.yml` that fails until you declare one) | `ActionDogfoodOptions` - the scenario that exercises the action end-to-end via `uses: ./` |
| `license` | `MIT` | SPDX identifier for the generated `LICENSE` |
| `copyrightOwner` / `copyrightPeriod` | `Xpert Software` / current year | Named in the `LICENSE` |

`ActionDogfoodOptions`/`ActionDogfoodStep` - the dogfood scenario (`test-dogfood.yml`):

```text
interface ActionDogfoodOptions {
  readonly scenario: ActionDogfoodStep[]; // one or more, run in order - required
  readonly cleanup: string[];             // shared, run once at the end with `if: always()` - required
}

interface ActionDogfoodStep {
  readonly name: string;                    // labels this step-group's generated workflow steps
  readonly id?: string;                     // step id for the `uses: ./` call; default: a slug of `name`
  readonly fixtureSteps?: string[];         // shell, before the invocation (default: none)
  readonly inputs?: Record<string, string>; // `with:` for this invocation (default: none)
   readonly assertions: string[];            // shell, after the invocation - required; the step runs under set -euo pipefail so any failing line fails the job
}
```

Most actions need exactly one `scenario` step. Actions with a re-run/no-op/idempotency behavior to verify (e.g. `auto-commit`'s no-op-on-no-change path, `create-pull-request`'s reuse-the-PR path) declare two - the second typically omits `fixtureSteps` so its invocation sees no new state, and its assertion checks the opposite outcome of the first. Reference an invocation's own outputs from a later assertion via `${{ steps.<id>.outputs.<name> }}`, using either the default slug or an explicit `id`.

## SonarCloud (opt-in)

SonarCloud is a shared, **opt-in** capability on every project type (CDK, Java, GitHub Action and Vue). Set `sonarHostUrl` on any type and it generates a `.github/workflows/sonar.yml` that runs a pinned, SHA-256-verified Sonar Scanner CLI and blocks the PR on the quality gate. Omit it and no `sonar.yml` is generated. The Maven build itself never runs a Sonar step.

Shared options (accepted by the CDK types, every Java type, `GitHubActionProject` and `VueViteAppProject`):

| Option | Default | Description |
| --- | --- | --- |
| `sonarHostUrl` | - (required to enable) | URL of your SonarCloud instance (e.g. `https://sonarcloud.io`); must be reachable from github.com-hosted runners |
| `sonarOrganization` | `xpertss` | SonarCloud org key (`sonar.organization`); required by the Scanner CLI, not derived from the token |
| `sonarProjectKey` | `${sonarOrganization}_${name}` | `sonar.projectKey` - the org + project key SonarCloud uses (e.g. `xpertss_create-pull-request`); without the npm scope for `VueViteAppProject` |
| `sonarTokenSecret` | `SONAR_TOKEN` | GitHub secret holding the Sonar token |
| `sonarPullRequestGate` | `true` | Whether `sonar.yml` also runs on `pull_request` as a pass/fail gate |

Inclusions differ by type: a `GitHubActionProject` scans `action.yml`/`.github/workflows/**`/`**/*.sh` explicitly (YAML and shell are not in Sonar's default-recognized set), while the CDK and Java types rely on Sonar's default inclusions for their languages.

```typescript
new CdkInfraProject({
  name: 'my-infra',
  sonarHostUrl: 'https://sonarcloud.io',   // adds sonar.yml
});
```

Requires the `SONAR_TOKEN` secret (rename it with `sonarTokenSecret`).

## Required GitHub secrets

| Secret | Used by | Notes |
| --- | --- | --- |
| `AWS_ACCOUNT_ID` | CDK types | Account the `deploy` workflow assumes `gha-cdk-deploy` in; per-repo (public repos can't read org secrets) |
| `PROJEN_APP_ID` / `PROJEN_APP_PRIVATE_KEY` | CDK/Java types and `VueViteAppProject` (not the action types) | The `builder` GitHub App used by core projen's self-mutation and dependency-upgrade PRs; a short-lived token is minted per run. Override via `projenCredentials` |
| `SONAR_TOKEN` | any type with `sonarHostUrl` set | SonarCloud scan in `sonar.yml`; override the secret name via `sonarTokenSecret` |
| `DOCKER_USERNAME` / `DOCKER_PASSWORD` | `JavaServiceProject` | Docker image push |
| `MAVEN_GPG_PRIVATE_KEY`, `MAVEN_GPG_PASSPHRASE`, `MAVEN_CENTRAL_USERNAME`, `MAVEN_CENTRAL_PASSWORD` | `JavaLibraryProject` | Intended to be **organization** secrets, shared by every library repo; the workflow reads the names and does not care whether they are repo- or org-level. Passed only to the publish step. The key must be the primary signing key, published to a keyserver; the user is the Central user token. |
| `RPM_GPG_PRIVATE_KEY`, `RPM_GPG_PASSPHRASE` | `DeployableRelease` | **Environment** secrets of the `release` environment (required reviewers, `main` only), so only an approved release job can read them. The key is ASCII-armored. |
| none | `GhcrImagePublish`, `ContainerImageProject` | The push uses the job's `GITHUB_TOKEN` (`packages: write`); cosign signing and the provenance attestation use the job's OIDC token (`id-token: write`, `attestations: write`) |
| `RPM_GPG_PRIVATE_KEY`, `RPM_GPG_PASSPHRASE` | `DnfRepositorySiteProject` | The same release key, as **environment** secrets of `github-pages` (`main` only, no required reviewer: every release runs the rebuild). It signs `repomd.xml`; the RPMs were signed by their own releases. |
| none | `VueViteAppProject` | npm trusted publishing uses the job's OIDC token (`id-token: write`) in the `npm` environment |
| `RELEASE_DISPATCH_APP_ID`, `RELEASE_DISPATCH_APP_PRIVATE_KEY` | `DeployableRelease` with `indexRepo` | A GitHub App installed only on the index repo, with only **Contents: write**; the job mints a token for that repo per run |

## Customizing `.gitignore`

Every project type already ignores JetBrains IDE state (`/.idea/*`) and the `/spec/` directory with all of its subdirectories (local plans and specs, never committed). The Java types also ignore Maven `target/` output and Eclipse files. To ignore more, call the inherited `addGitIgnore()` method after constructing the project in your `.projenrc.ts`:

```typescript
// .projenrc.ts
import { CdkInfraProject } from '@xpertss/projen-types';

const project = new CdkInfraProject({
  name: 'my-infra',
});

project.addGitIgnore('*.log');
project.addGitIgnore('.env.*');
project.addGitIgnore('/build/');

project.synth();
```

The same works for every type - just swap the class (e.g. `JavaServiceProject`, `GitHubActionProject`). Each call takes one standard gitignore glob pattern. There is no `gitignore` constructor option: the project types' option interfaces do not expose one, so patterns go through `addGitIgnore()` instead.

Re-run `npx projen` after editing - `.gitignore` is a generated file, so hand-editing it is caught by the drift check.

## Troubleshooting

**`Unable to find projen project. Use "projen new" to create a new project.`**
If the directory already has a `.projenrc.ts`, this error means the rc has
never been synthesized (there's no `.projen/tasks.json`), not that you need a
new project. See [Starting from an existing `.projenrc.ts`](#starting-from-an-existing-projenrcts).

## Going further

The project types are composed from smaller components you can also attach to your own projects:

| Component | Applies to | Purpose |
| --- | --- | --- |
| `AppRuntimeScaffold` | `NodeProject` | App source skeleton (`app.ts` + handlers) |
| `DatabaseComponent` | `NodeProject` | Database construct stub + migration tool wiring |
| `EcrEcsConstructs` | `Project` | ECR + Fargate ECS construct helper |
| `EdgeNetworkingConstructs` | `Project` | Per-resource edge networking construct helpers |
| `MavenPom` | `Project` | A `pom.xml` with modules, BOM imports, dependency/plugin management, and exact versions only |
| `MavenModule` | `JavaMavenProject` | One module of a reactor (created by `addModule()`) |
| `MavenUpgradeReport` | `GitHubProject` | Nightly report-only `upgrade.yml` |
| `MavenCentralPublish` | `JavaMavenProject` | Manual-dispatch Maven Central publish workflow |
| `DockerPublish` | `JavaMavenProject` | Manual-dispatch Docker build+push workflow |
| `GitHubPackagesPublish` | `JavaMavenProject` | Manual-dispatch GitHub Packages publish workflow |
| `FlywayMigration` | `JavaSpringBootProject` | Flyway plugin/dependency + migrations directory |
| `CdkDeployHook` | `JavaMavenProject` | Manual-dispatch workflow that triggers `deploy.yml` in a companion CDK repo |
| `GraalVmNativeImage` | `JavaMavenProject` | Native executable built with GraalVM, fully static by default ([Native executables](#native-executables)) |
| `CodeIndexWorkflow` | `GitHubProject` | Code index generation on push to `main`; shared by the Java and CDK types |
| `ActionBuildWorkflow` | `GitHubProject` | The `lint` task (shellcheck/yamllint/pinned actionlint) + `build.yml` |
| `ActionDogfoodWorkflow` | `GitHubProject` | `test-dogfood.yml` from an `ActionDogfoodOptions` scenario |
| `SonarWorkflow` | `GitHubProject` | `sonar.yml` (SonarCloud scan via the Scanner CLI); opt-in, shared by every type via `sonarHostUrl` |

Example - adding a Docker publish to a `JavaMavenProject` (`JavaServiceProject` is the packaged version of this, with Spring Boot):

```typescript
import { DockerPublish, JavaMavenProject } from '@xpertss/projen-types';

const project = new JavaMavenProject({
  name: 'my-service',
  groupId: 'org.xpertss',
  artifactId: 'my-service',
});

new DockerPublish(project, { dockerRegistry: 'docker.io/acme' });

project.synth();
```

The full API reference, including every option and property, is in [API.md](./API.md).
