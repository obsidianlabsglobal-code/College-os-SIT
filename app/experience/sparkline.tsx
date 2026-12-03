// A micro line chart over a series the page already holds. Values are ratios from 0 to 1 in time order; the label carries the
// same figures as text, so the drawing is never the only way to read them. Fewer than two points draw nothing.
export function Sparkline({ values, label }: { values: readonly number[]; label: string }) {
  if (values.length < 2) return null;
  const x = (index: number) => 2 + 96 * index / (values.length - 1);
  const y = (value: number) => 22 - 20 * Math.min(1, Math.max(0, value));
  const last = values.length - 1;
  return <svg className="sparkline" viewBox="0 0 100 24" role="img" aria-label={label}>
    <path pathLength={1} d={values.map((value, index) => `${index ? "L" : "M"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join("")} />
    <circle cx={x(last)} cy={y(values[last])} r="2.5" />
  </svg>;
}
