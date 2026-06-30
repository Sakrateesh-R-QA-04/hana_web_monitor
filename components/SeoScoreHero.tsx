/**
 * SEO score hero — denser, more visual replacement for the 5-card stat row.
 *
 * Layout: two-column card.
 *   Left  — circular progress ring with the score in the centre, plus the
 *           scoring formula (pass=1 · warn=0.5 · fail=0).
 *   Right — stacked horizontal "issue distribution" bar segmented by
 *           severity, plus the four severity counts as inline chips.
 *
 * On narrow screens the two columns stack. Uses our existing theme tokens
 * (text-up / text-down / text-warn / text-brand-600) so it inherits dark
 * mode automatically.
 */

type Counts = {
  fail: number;
  warn: number;
  pass: number;
  manual: number;
  info: number;
};

const SEG_COLORS = {
  fail: "bg-down",
  warn: "bg-warn",
  pass: "bg-up",
  manual: "bg-brand-500",
  info: "bg-[color:var(--border)]",
} as const;

const DOT_COLORS = {
  fail: "bg-down",
  warn: "bg-warn",
  pass: "bg-up",
  manual: "bg-brand-500",
  info: "bg-[color:var(--muted)]",
} as const;

export function SeoScoreHero({
  score,
  counts,
}: {
  /** Audit score 0–100, or null when not yet computed. */
  score: number | null;
  counts: Counts;
}) {
  const total =
    counts.fail + counts.warn + counts.pass + counts.manual + counts.info;
  const tone =
    score == null
      ? "neutral"
      : score >= 80
        ? "up"
        : score >= 50
          ? "warn"
          : "down";

  return (
    <div className="card p-4 grid gap-4 md:grid-cols-[auto_1fr] md:items-center">
      {/* LEFT — score ring */}
      <div className="flex items-center gap-4 md:pr-4 md:border-r md:border-[color:var(--border)]">
        <ScoreRing score={score} tone={tone} />
        <div className="min-w-0">
          <div className="text-xs text-[color:var(--muted)] uppercase tracking-wide">
            SEO score
          </div>
          <div
            className={`text-3xl font-semibold leading-none mt-1 ${
              tone === "up"
                ? "text-up"
                : tone === "warn"
                  ? "text-warn"
                  : tone === "down"
                    ? "text-down"
                    : ""
            }`}
          >
            {score == null ? "—" : `${score}`}
            <span className="text-base font-normal text-[color:var(--muted)] ml-1">
              / 100
            </span>
          </div>
          <div className="text-[11px] text-[color:var(--muted)] mt-1.5">
            pass=1 · warn=0.5 · fail=0
          </div>
        </div>
      </div>

      {/* RIGHT — distribution bar + severity chips */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <div className="text-xs text-[color:var(--muted)] uppercase tracking-wide">
            Issue distribution
          </div>
          <div className="text-xs text-[color:var(--muted)]">
            {total.toLocaleString()} issue{total === 1 ? "" : "s"}
          </div>
        </div>

        {/* Stacked horizontal bar — only render visible segments. */}
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-[color:var(--bg)] border">
          {(["fail", "warn", "manual", "pass", "info"] as const).map((k) => {
            const v = counts[k];
            if (v === 0 || total === 0) return null;
            const pct = (v / total) * 100;
            return (
              <div
                key={k}
                className={SEG_COLORS[k]}
                style={{ width: `${pct}%` }}
                title={`${v} ${k}`}
              />
            );
          })}
        </div>

        {/* Severity counts as a row of compact chips. */}
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
          <SevChip label="Fails" value={counts.fail} k="fail" hint="must-fix" />
          <SevChip label="Warnings" value={counts.warn} k="warn" hint="should-fix" />
          <SevChip label="Passes" value={counts.pass} k="pass" hint="rules met" />
          <SevChip
            label="Manual"
            value={counts.manual}
            k="manual"
            hint="human review"
          />
        </div>
      </div>
    </div>
  );
}

function SevChip({
  label,
  value,
  k,
  hint,
}: {
  label: string;
  value: number;
  k: keyof typeof DOT_COLORS;
  hint: string;
}) {
  const valueColor =
    k === "fail"
      ? "text-down"
      : k === "warn"
        ? "text-warn"
        : k === "pass"
          ? "text-up"
          : k === "manual"
            ? "text-brand-600"
            : "text-[color:var(--muted)]";
  return (
    <div className="rounded-md border px-2.5 py-1.5 flex items-center gap-2 min-w-0">
      <span
        aria-hidden
        className={`shrink-0 h-2 w-2 rounded-full ${DOT_COLORS[k]}`}
      />
      <div className="min-w-0">
        <div className="flex items-baseline gap-1.5">
          <span className={`text-base font-semibold ${valueColor}`}>{value}</span>
          <span className="text-xs text-[color:var(--muted)] truncate">{label}</span>
        </div>
        <div className="text-[10px] text-[color:var(--muted)] truncate">
          {hint}
        </div>
      </div>
    </div>
  );
}

function ScoreRing({
  score,
  tone,
  size = 88,
}: {
  score: number | null;
  tone: "up" | "warn" | "down" | "neutral";
  size?: number;
}) {
  const stroke = 8;
  const r = (size - stroke) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;
  const safeScore = score == null ? 0 : Math.max(0, Math.min(100, score));
  const dash = (safeScore / 100) * circumference;

  // Tailwind tokens via currentColor — set color on the parent.
  const ringColor =
    tone === "up"
      ? "text-up"
      : tone === "warn"
        ? "text-warn"
        : tone === "down"
          ? "text-down"
          : "text-[color:var(--muted)]";

  return (
    <div
      className={`relative shrink-0 ${ringColor}`}
      style={{ width: size, height: size }}
      aria-hidden
    >
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          strokeWidth={stroke}
          className="stroke-[color:var(--border)]"
        />
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circumference - dash}`}
          stroke="currentColor"
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <span className="text-xl font-bold">
          {score == null ? "—" : score}
        </span>
      </div>
    </div>
  );
}
