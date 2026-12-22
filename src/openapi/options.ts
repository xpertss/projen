import { JavaLibraryProjectOptions } from '../java/options';

/** One OpenAPI spec of a contract repo. */
export interface OpenApiSpec {
  /**
   * The spec's name: its folder under `specs/`, the Maven execution id, and
   * the TypeScript client's subpath export. Lower case letters, digits and
   * `-`, starting with a letter.
   */
  readonly name: string;

  /**
   * Path of the spec, relative to the repo root.
   * @default "specs/<name>/openapi.yaml"
   */
  readonly path?: string;

  /**
   * Root Java package for this spec's generated code: client API classes in
   * `<root>.client`, models in `<root>.model`, generator support classes in
   * `<root>.client.invoker`; server interfaces (`OpenApiServerInterfaces`) in
   * `<root>.server` and their models in `<root>.server.model`. Required when
   * the name is not a valid package segment (a Java keyword such as `public`,
   * or a name with `-`): synthesis fails without it.
   *
   * @default "<groupId>.api.<name>"
   */
  readonly javaPackage?: string;
}

/** The TypeScript client of an `OpenApiContractProject`. */
export interface OpenApiTypeScriptClientOptions {
  /** The npm package name, e.g. `@xpertss/obeya-api-client`. */
  readonly packageName: string;
}

/** Options for `OpenApiContractProject`. */
export interface OpenApiContractProjectOptions extends JavaLibraryProjectOptions {
  /**
   * The specs, in order.
   * @default - every `specs/<name>/openapi.yaml` in the repo; a sample
   * `specs/example/openapi.yaml` when there is none yet
   */
  readonly specs?: OpenApiSpec[];

  /**
   * Generate and publish a TypeScript client (`openapi-typescript` types plus
   * an `openapi-fetch` client, one subpath export per spec) to npmjs.com,
   * from the same release as the Java artifacts.
   * @default - no TypeScript client
   */
  readonly typescriptClient?: OpenApiTypeScriptClientOptions;

  /**
   * Maven artifactId of the Java client module.
   * @default "<artifactId>-client"
   */
  readonly javaClientArtifactId?: string;

  /**
   * Maven artifactId of the specs jar, which implementing repos unpack
   * (`OpenApiServerInterfaces`).
   * @default "<artifactId>-specs"
   */
  readonly specsArtifactId?: string;

  /**
   * Fail a pull request whose breaking spec change is not carried by a
   * breaking release (`feat!:`/`fix!:` PR title, or a breaking commit already
   * in the release window). The protocol-version check runs either way.
   * @default true
   */
  readonly breakingChangeCheck?: boolean;
}

/** Options for `OpenApiServerInterfaces`. */
export interface OpenApiServerInterfacesOptions {
  /**
   * The contract repo's specs jar, `groupId/artifactId@version` (e.g.
   * `org.xpertss.obeya/obeya-api-specs@1.4.0`). Its version is managed in the
   * root `<dependencyManagement>`, so the nightly update report lists new
   * releases like any dependency.
   */
  readonly specsArtifact: string;

  /** The specs to implement, by name (`['public', 'runner']`). */
  readonly specs: string[];

  /**
   * Root package per spec name, the same `javaPackage` the contract repo uses.
   * Interfaces go in `<root>.server`, models in `<root>.server.model`.
   * @default "<specs groupId>.api.<name>" (a synth error for a name that is
   * not a valid package segment)
   */
  readonly packages?: { [spec: string]: string };

  /**
   * Generator `configOptions`, merged over the defaults: `interfaceOnly`,
   * `useTags`, `useSpringBoot4`, `useJackson3`, `useJakartaEe`,
   * `skipDefaultInterface`, `hideGenerationTimestamp` (all `true`),
   * `openApiNullable` (`false`), `annotationLibrary` and
   * `documentationProvider` (`none`).
   * @default - the defaults
   */
  readonly generatorOptions?: { [option: string]: string };
}
