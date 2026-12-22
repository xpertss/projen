// Java keywords and literals that cannot be a package segment (JLS 3.9).
const RESERVED = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float',
  'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native',
  'new', 'package', 'private', 'protected', 'public', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'void',
  'volatile', 'while', 'true', 'false', 'null', '_',
]);

const SPEC_NAME = /^[a-z][a-z0-9-]*$/;

/** @internal Throws unless `name` is a usable spec name. */
export function assertSpecName(name: string): void {
  if (!SPEC_NAME.test(name)) {
    throw new Error(`OpenAPI spec name "${name}" must be lower case letters, digits and "-", starting with a letter.`);
  }
}

/** @internal True if `pkg` is a valid Java package name. */
export function isJavaPackage(pkg: string): boolean {
  return pkg.split('.').every((segment) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment) && !RESERVED.has(segment));
}

/**
 * @internal The root package of a spec's generated code (F048 D2): the given
 * one, or `<groupId>.api.<name>`. There is no automatic mapping of a name that
 * cannot be a package segment (`public`, `job-runner`): synthesis fails and
 * asks for the package.
 *
 * @param context who asks, for the error message
 */
export function rootPackage(groupId: string, name: string, explicit: string | undefined, context: string): string {
  const pkg = explicit ?? `${groupId}.api.${name}`;
  if (!isJavaPackage(pkg)) {
    throw new Error(
      explicit
        ? `${context}: "${explicit}" (the package of spec "${name}") is not a valid Java package name.`
        : `${context}: spec "${name}" cannot be a Java package segment (a keyword, or not an identifier), so "${pkg}" is not a valid package. Set its package explicitly, e.g. "${groupId}.api.${name.replace(/[^A-Za-z0-9]/g, '')}api".`,
    );
  }
  return pkg;
}

/** @internal `job-runner` -> `JobRunner`. */
export function pascalCase(name: string): string {
  return name.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
}
