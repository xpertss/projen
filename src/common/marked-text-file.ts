import { Project, TextFile } from 'projen';

/**
 * A `TextFile` whose first line is the projen marker as a comment (`#` unless
 * another prefix is given), on either side of projen's change to `TextFile`:
 * older releases expose the marker for the caller to write; newer ones turn it
 * off by default and, when it is on, prepend it themselves (with
 * `markerCommentPrefix`).
 */
export function markedTextFile(project: Project, path: string, commentPrefix = '#'): TextFile {
  // a variable, not a literal: older releases do not know `markerCommentPrefix`
  const options = { marker: true, markerCommentPrefix: commentPrefix };
  const file = new TextFile(project, path, options);
  // Reflect.has rather than `in`: newer releases declare the member, so `in`
  // would narrow `file` to `never` and fail to compile against them.
  const prependsMarker = Reflect.has(file, 'markerCommentPrefix');
  if (!prependsMarker && file.marker) {
    file.addLine(`${commentPrefix} ${file.marker}`);
  }
  return file;
}
