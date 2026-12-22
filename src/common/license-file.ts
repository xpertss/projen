import * as fs from 'node:fs';
import * as path from 'node:path';
import { Project, TextFile } from 'projen';

const LICENSE_NAMES: Record<string, string> = {
  MIT: 'MIT License',
};

/** The SPDX id each project's `LICENSE` was written with. */
const licenses = new WeakMap<Project, string>();

/**
 * The SPDX id of the project's generated `LICENSE`, or undefined when it has
 * none (F049: the default `License:` of an RPM).
 */
export function projectLicense(project: Project): string | undefined {
  return licenses.get(project);
}

/**
 * Write a `LICENSE` file that prepends a human-readable license name header
 * (e.g. `MIT License`) before the standard SPDX copyright + grant text.
 */
export function addLicenseFile(
  project: Project,
  options: {
    readonly spdx: string;
    readonly copyrightOwner?: string;
    readonly copyrightPeriod?: string;
  },
): void {
  const spdx = options.spdx;
  const licenseDir = path.join(path.dirname(require.resolve('projen')), '..', 'license-text');
  const templatePath = path.join(licenseDir, `${spdx}.txt`);

  if (!fs.existsSync(templatePath)) {
    throw new Error(`unsupported license ${spdx}`);
  }

  const years = options.copyrightPeriod ?? new Date().getFullYear().toString();
  const owner = options.copyrightOwner;

  let text = fs.readFileSync(templatePath, 'utf-8');
  text = text.replace(/\$copyright_period/g, years);

  if (text.indexOf('$copyright_owner') !== -1) {
    if (!owner) {
      throw new Error(`The ${spdx} license requires "copyrightOwner" to be specified`);
    }
    text = text.replace(/\$copyright_owner/g, owner);
  }

  const header = LICENSE_NAMES[spdx] ?? spdx;
  const lines = text.trim().split('\n');

  licenses.set(project, spdx);
  new TextFile(project, 'LICENSE', {
    marker: false,
    committed: true,
    lines: [header, '', ...lines],
  });
}
