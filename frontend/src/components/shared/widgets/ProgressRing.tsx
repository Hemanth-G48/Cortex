interface ProgressRingProps {
  progress: number;   // 0..1
  size?: number;
  strokeWidth?: number;
  /** Optional override colour (Quest Centre widget). Omitted: the design-system ring colour (`md-ring-arc`). */
  color?: string;
}

/** SVG circular progress ring for the pomodoro timer. Decorative: the time and mode are text next to it. */
export const ProgressRing = ({ progress, size = 200, strokeWidth = 6, color }: ProgressRingProps) => {
  const r = (size - strokeWidth) / 2;
  const circum = 2 * Math.PI * r;
  const offset = circum - Math.min(1, Math.max(0, progress)) * circum;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="progress-ring" aria-hidden="true" focusable="false">
      <circle className="md-ring-track" cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={strokeWidth} />
      <circle
        className={`md-ring-anim${color ? '' : ' md-ring-arc'}`}
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeDasharray={circum}
        strokeDashoffset={offset}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
    </svg>
  );
};
