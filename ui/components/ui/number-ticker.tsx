import * as React from "react";

interface NumberTickerProps {
  value: number;
  /** Render decimals. */
  decimals?: number;
  /** Prefix like "$". */
  prefix?: string;
  /** Suffix like "%". */
  suffix?: string;
  /** Animation duration in ms. */
  duration?: number;
  /** Apply locale grouping. */
  grouping?: boolean;
  className?: string;
}

/**
 * Animated number that tweens from 0 → value on mount and on value change.
 * No external dep — uses requestAnimationFrame.
 */
export function NumberTicker({
  value, decimals = 0, prefix = "", suffix = "",
  duration = 900, grouping = true, className,
}: NumberTickerProps) {
  const [display, setDisplay] = React.useState(0);
  const fromRef = React.useRef(0);
  const startRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    fromRef.current = display;
    startRef.current = null;
    let raf = 0;

    const step = (ts: number) => {
      if (startRef.current === null) startRef.current = ts;
      const t = Math.min(1, (ts - startRef.current) / duration);
      // ease-out cubic
      const eased = 1 - Math.pow(1 - t, 3);
      const v = fromRef.current + (value - fromRef.current) * eased;
      setDisplay(v);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, duration]);

  const formatted = grouping
    ? new Intl.NumberFormat("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }).format(display)
    : display.toFixed(decimals);

  return <span className={className}>{prefix}{formatted}{suffix}</span>;
}
