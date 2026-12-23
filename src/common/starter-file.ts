import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Project, SampleFile } from 'projen';

/**
 * A file written once, then the repo's own.
 *
 * Unlike a plain `SampleFile`, it also takes over a file that an earlier
 * release generated on every synth: projen's cleanup deletes a file it no
 * longer manages, which would lose what the repo had put in it.
 */
export class StarterFile extends SampleFile {
  private readonly file: string;
  private existing?: Buffer;

  constructor(project: Project, path: string, lines: string[]) {
    super(project, path, { contents: `${lines.join('\n')}\n` });
    this.file = join(project.outdir, path);
  }

  /** Runs before the cleanup. */
  public preSynthesize(): void {
    this.existing = existsSync(this.file) ? readFileSync(this.file) : undefined;
  }

  /** Runs after the cleanup. */
  public synthesize(): void {
    if (this.existing && !existsSync(this.file)) {
      writeFileSync(this.file, this.existing);
    }
    super.synthesize();
  }
}
