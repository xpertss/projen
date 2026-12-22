import { OpenApiSpec } from '../options';
import { assertSpecName, rootPackage } from '../packages';

/** @internal A spec with every default filled in. */
export interface ResolvedSpec {
  readonly name: string;
  readonly path: string;
  readonly javaPackage: string;
}

/**
 * @internal Fills in each spec's path and root package and checks the names
 * (unique, usable as a folder, task argument and export path).
 */
export function resolveSpecs(groupId: string, specs: readonly OpenApiSpec[], context: string): ResolvedSpec[] {
  if (!specs.length) {
    throw new Error(`${context}: at least one OpenAPI spec is required.`);
  }
  const seen = new Set<string>();
  return specs.map((spec) => {
    assertSpecName(spec.name);
    if (seen.has(spec.name)) {
      throw new Error(`${context}: spec "${spec.name}" is listed twice.`);
    }
    seen.add(spec.name);
    return {
      name: spec.name,
      path: spec.path ?? `specs/${spec.name}/openapi.yaml`,
      javaPackage: rootPackage(groupId, spec.name, spec.javaPackage, context),
    };
  });
}
