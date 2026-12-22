import { Area, AreaChart, ResponsiveContainer } from "recharts";

interface AreaSparkProps {
  data: number[];
  /** Tailwind text-color class — converted to CSS color via currentColor. */
  color?: string;
  height?: number;
  fillOpacity?: number;
}

/**
 * Mini area chart for KPI tiles. More visual depth than a plain line.
 */
export function AreaSpark({
  data, color = "currentColor", height = 36, fillOpacity = 0.18,
}: AreaSparkProps) {
  const id = `as-${data.join("-")}`;
  const chartData = data.map((v, i) => ({ i, v }));

  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={chartData} margin={{ top: 2, right: 0, bottom: 2, left: 0 }}>
        <defs>
          <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={fillOpacity} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area
          type="monotone"
          dataKey="v"
          stroke={color}
          strokeWidth={1.6}
          fill={`url(#${id})`}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
