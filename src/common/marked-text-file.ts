import { Project, TextFile } from 'projen';

/**
 * A `TextFile` whose first line is the projen marker as a `#` comment, on
 * either side of projen's change to `TextFile`: older releases expose the
 * marker for the caller to write; newer ones turn it off by default and,
 * when it is on, prepend it themselves (with `markerCommentPrefix`).
 */
export function markedTextFile(project: Project, path: string): TextFile {
  const file = new TextFile(project, path, { marker: true });
  if (!('markerCommentPrefix' in file) && file.marker) {
    file.addLine(`# ${file.marker}`);
  }
  return file;
}
