// A leading YAML block: an opening '---' line, optional body, closing '---' line.
// Anchored to the start, so a markdown rule later in a note is not touched.
// A summary cut short by the backend ends the closing fence with an ellipsis (…), so accept that too.
const FRONT_MATTER_RE = /^\s*---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|…|$)/;

/** Body text with any leading front-matter block removed (F-04: YAML must not show as content). */
export function stripFrontMatter(text: string): string {
  return text.replace(FRONT_MATTER_RE, '').trim();
}

/** Display only: drop a leading markdown heading marker ("# ", "## ") from a snippet (N-04). */
export function stripHeadingMarker(text: string): string {
  return text.replace(/^\s*#{1,6}\s+/, '');
}
