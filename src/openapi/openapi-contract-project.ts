import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SampleFile } from 'projen';
import { OpenApiBreakingCheck } from './components/openapi-breaking-check';
import { OpenApiJavaClient } from './components/openapi-java-client';
import { OpenApiLint } from './components/openapi-lint';
import { OpenApiSpecsModule } from './components/openapi-specs-module';
import { OpenApiTypeScriptClient } from './components/openapi-typescript-client';
import { resolveSpecs } from './components/resolve-specs';
import { OpenApiContractProjectOptions, OpenApiSpec } from './options';
import { JavaLibraryProject } from '../java/java-library-project';

const SAMPLE_SPEC = `openapi: 3.1.0
info:
  title: Example
  description: A sample spec. Replace it, or add more specs as specs/<name>/openapi.yaml.
  contact:
    name: The API owners
  version: 1.0.0
servers:
  - url: http://localhost:8080
tags:
  - name: items
    description: Items
paths:
  /items:
    get:
      operationId: listItems
      summary: List the items
      description: Lists every item.
      tags: [items]
      responses:
        '200':
          description: The items
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/Item'
  /items/{id}:
    get:
      operationId: getItem
      summary: Get one item
      description: Gets the item with this id.
      tags: [items]
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        '200':
          description: The item
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Item'
        '404':
          description: No item has this id
components:
  schemas:
    Item:
      type: object
      required: [id, name]
      properties:
        id:
          type: string
        name:
          type: string
`;

/**
 * A repo of OpenAPI specs that publishes everything its consumers build
 * against from one release (F048): the specs jar (`api-specs`) and a Java
 * client (`java-client`) to Maven Central, and optionally a TypeScript client
 * (`ts-client`) to npmjs.com.
 *
 * It is a `JavaLibraryProject` (multi-module), so it keeps that type's Central
 * release: the version computed from the commits, `release:version`, signing,
 * and the on-demand `publish-maven-central` workflow, which here also publishes
 * the TypeScript client (after Central, before the tag; `skip_central` finishes
 * a run whose npm step failed) and writes the GitHub Release from the commits
 * grouped by scope plus every spec's protocol version. There is no changelog
 * file.
 *
 * Each spec's `info.version` is its protocol version. Pull requests run
 * Spectral (in the build) and the contract job: `oasdiff` against the latest
 * tag, requiring a major `info.version` bump for a breaking change and a
 * minor one for any other API change, and a breaking PR title for a breaking
 * change (`breakingChangeCheck`).
 */
export class OpenApiContractProject extends JavaLibraryProject {
  /** The specs, with their defaults filled in. */
  public readonly specs: OpenApiSpec[];
  public readonly specsModule: OpenApiSpecsModule;
  public readonly javaClient: OpenApiJavaClient;
  /** Set only when `typescriptClient` is given. */
  public readonly typescriptClient?: OpenApiTypeScriptClient;
  public readonly lint: OpenApiLint;
  public readonly contractCheck: OpenApiBreakingCheck;

  constructor(options: OpenApiContractProjectOptions) {
    super({ ...options, sample: false });

    const declared = options.specs ?? this.discoverSpecs();
    this.specs = resolveSpecs(options.groupId, declared, 'OpenApiContractProject').map((s) => ({ ...s }));

    this.specsModule = new OpenApiSpecsModule(this, {
      artifactId: options.specsArtifactId ?? `${options.artifactId}-specs`,
    });
    this.javaClient = new OpenApiJavaClient(this, {
      artifactId: options.javaClientArtifactId ?? `${options.artifactId}-client`,
      specs: this.specs,
    });
    this.lint = new OpenApiLint(this, { specs: this.specs });
    this.contractCheck = new OpenApiBreakingCheck(this, {
      specs: this.specs,
      breakingGate: options.breakingChangeCheck,
    });

    // Lint before Maven, so a bad spec fails before anything is generated.
    this.testTask.prependSpawn(this.lint.task);

    if (options.typescriptClient) {
      this.typescriptClient = new OpenApiTypeScriptClient(this, {
        packageName: options.typescriptClient.packageName,
        specs: this.specs,
        repositoryUrl: options.url,
        description: options.description,
        license: options.license,
      });
      this.testTask.spawn(this.typescriptClient.task);

      const dir = this.typescriptClient.dir;
      this.centralPublish.addPostUploadSteps({
        idToken: true,
        dryRunSteps: [
          {
            name: 'Build the TypeScript client (dry run)',
            env: { VERSION: '${{ steps.version.outputs.version }}' },
            run: [
              `npm version "$VERSION" --no-git-tag-version --workspace ${dir}`,
              `npx projen ${this.typescriptClient.task.name}`,
              `npm publish --workspace ${dir} --dry-run`,
            ].join('\n'),
          },
        ],
        steps: [
          {
            // npm trusted publishing: the job's OIDC token, no npm secret;
            // provenance is attached.
            name: 'Publish the TypeScript client to npm',
            env: { VERSION: '${{ steps.version.outputs.version }}' },
            run: [
              `npm version "$VERSION" --no-git-tag-version --workspace ${dir}`,
              `npx projen ${this.typescriptClient.task.name}`,
              `npm publish --workspace ${dir} --provenance --access public`,
            ].join('\n'),
          },
        ],
      });
    }

    this.centralPublish.useReleaseNotes(`npx projen ${this.contractCheck.releaseNotesTask.name}`);
  }

  /**
   * Every `specs/<name>/openapi.yaml` in the repo, by name. A new repo gets a
   * sample spec, written once.
   */
  private discoverSpecs(): OpenApiSpec[] {
    const specsDir = join(this.outdir, 'specs');
    const names = existsSync(specsDir)
      ? readdirSync(specsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && existsSync(join(specsDir, entry.name, 'openapi.yaml')))
        .map((entry) => entry.name)
        .sort()
      : [];
    if (names.length) {
      return names.map((name) => ({ name }));
    }
    new SampleFile(this, 'specs/example/openapi.yaml', { contents: SAMPLE_SPEC });
    return [{ name: 'example' }];
  }
}
