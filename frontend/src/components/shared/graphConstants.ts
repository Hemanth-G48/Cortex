/** Node kind → design token. The canvas reads the token's value at draw time, so the graph follows the theme. */
export const KIND_COLORS: Record<string, string> = {
  document: 'var(--ds-chart-1)',
  concept: 'var(--ds-chart-2)',
  tag: 'var(--ds-chart-3)',
};

/** Used when a token cannot be read (a kind without a token, or no stylesheet loaded). */
export const NEUTRAL_COLOR = 'rgb(128, 128, 128)';

/** Current value of a CSS custom property, or '' when it is not defined. */
export const readToken = (name: string): string =>
  typeof document === 'undefined' ? '' : getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** Turn `var(--ds-x)` into the token's current colour; any other colour passes through. */
export const resolveColor = (color: string): string => {
  const m = /^var\((--[\w-]+)\)$/.exec(color);
  return m ? readToken(m[1]) || NEUTRAL_COLOR : color;
};
