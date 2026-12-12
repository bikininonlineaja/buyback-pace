import type { DailyPoint } from "@/lib/types";
import { usdCompact, usdFull, utcDate } from "./format-ui";

/**
 * Closed-day DEX volume as plain SVG bars. Missing days stay visibly
 * missing (a hatched stub, never a zero bar pretending to be data);
 * partial days carry a tick above the bar.
 */
export default function VolumeChart({
  daily,
  mean,
  median,
  partialDays,
  symbol,
}: {
  daily: DailyPoint[];
  mean: number | null;
  median: number | null;
  partialDays: string[];
  symbol: string;
}) {
  const W = 760;
  const H = 252;
  const L = 74; // room for money labels
  const R = 10;
  const T = 14;
  const B = 30; // room for dates
  const plotW = W - L - R;
  const plotH = H - T - B;

  const values = daily.map((d) => d.volumeUsd).filter((v): v is number => v !== null && Number.isFinite(v));
  const max = values.length ? Math.max(...values) : 0;

  if (!daily.length || max <= 0) {
    return <p className="empty-note">No closed-day volume to draw for this selection.</p>;
  }

  const slot = plotW / daily.length;
  const barW = Math.max(3, slot * 0.68);
  const y = (v: number) => T + plotH - (v / max) * plotH;
  const partial = new Set(partialDays);
  const missing = daily.filter((d) => d.volumeUsd === null).length;

  const line = (v: number | null, cls: string) =>
    v !== null && v > 0 && v <= max ? (
      <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={cls} />
    ) : null;

  const dateTicks = [0, Math.floor((daily.length - 1) / 2), daily.length - 1].filter(
    (i, idx, arr) => arr.indexOf(i) === idx,
  );

  return (
    <figure className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${symbol} closed-day DEX volume, ${daily.length} days from ${utcDate(daily[0].date)} to ${utcDate(daily[daily.length - 1].date)}. Highest day ${usdFull(max)}. Mean ${usdFull(mean)}, median ${usdFull(median)}. ${missing} missing days.`}
      >
        <defs>
          <pattern id="bp-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" className="hatch-bg" />
            <line x1="0" y1="0" x2="0" y2="5" className="hatch-line" />
          </pattern>
        </defs>

        {[max, max / 2].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="grid" />
            <text x={L - 8} y={y(v) + 4} textAnchor="end" className="axis">
              {usdCompact(v)}
            </text>
          </g>
        ))}

        {daily.map((d, i) => {
          const x = L + i * slot + (slot - barW) / 2;
          if (d.volumeUsd === null) {
            return (
              <g key={d.date}>
                <title>{`${utcDate(d.date)} — missing, no usable volume returned`}</title>
                <rect x={x} y={T + plotH - 18} width={barW} height={18} fill="url(#bp-hatch)" className="bar-missing" />
              </g>
            );
          }
          const h = Math.max(1.5, (d.volumeUsd / max) * plotH);
          return (
            <g key={d.date}>
              <title>
                {`${utcDate(d.date)} — ${usdFull(d.volumeUsd)}${partial.has(d.date) ? " (partial: some included pool missing)" : ""}`}
              </title>
              <rect
                x={x}
                y={T + plotH - h}
                width={barW}
                height={h}
                className={partial.has(d.date) ? "bar bar-partial" : "bar"}
              />
              {partial.has(d.date) ? (
                <line x1={x} x2={x + barW} y1={T + plotH - h - 5} y2={T + plotH - h - 5} className="partial-tick" />
              ) : null}
            </g>
          );
        })}

        {line(mean, "line-mean")}
        {line(median, "line-median")}
        <line x1={L} x2={W - R} y1={T + plotH} y2={T + plotH} className="baseline" />

        {dateTicks.map((i) => (
          <text
            key={daily[i].date}
            x={Math.min(W - R, Math.max(L, L + i * slot + slot / 2))}
            y={H - 8}
            textAnchor={i === 0 ? "start" : i === daily.length - 1 ? "end" : "middle"}
            className="axis"
          >
            {utcDate(daily[i].date)}
          </text>
        ))}
      </svg>
      <figcaption className="chart-legend">
        <span>
          <i className="swatch swatch-bar" aria-hidden="true" /> Closed UTC day
        </span>
        <span>
          <i className="swatch swatch-mean" aria-hidden="true" /> Mean {usdCompact(mean)}
        </span>
        <span>
          <i className="swatch swatch-median" aria-hidden="true" /> Median {usdCompact(median)}
        </span>
        {missing ? (
          <span>
            <i className="swatch swatch-missing" aria-hidden="true" /> Missing ({missing})
          </span>
        ) : null}
        {partialDays.length ? <span>Ticked bars are partial days.</span> : null}
      </figcaption>
    </figure>
  );
}
