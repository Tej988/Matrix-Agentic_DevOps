// Currency context — v2 · multi-currency.
//
// One place to answer three questions across the whole Cost
// Optimization module:
//
//   1. "What currency is the user viewing right now?"     → currency
//   2. "What's the FX rate + when was it captured?"       → rates, fetchedAt
//   3. "How do I format a USD value in that currency?"    → format()
//
// Base data always flows through the app in USD (that's the storage
// contract from the design brief §05). Conversion is a display-time
// concern handled entirely here. Any component that previously
// called `usd(n)` now calls `format(n)` from `useCurrency()` and
// automatically becomes multi-currency.
//
// Selection persists per-tenant in localStorage. A `?currency=`
// query-param overrides for shareable links (e.g. an INR view for
// a CFO — see design v2 · scenario 3).

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { getFxRates, type FxRates, type CurrencyCode } from "../../lib/api/cost";

// Symbol / locale mapping — used by Intl.NumberFormat to pick the
// right separator conventions and currency glyph. Kept explicit so
// we don't rely on browser locale (which would render INR in an
// English browser as "INR 2,431" instead of "₹2,431").
const CURRENCY_LOCALES: Record<CurrencyCode, string> = {
  USD: "en-US",
  EUR: "en-IE",
  GBP: "en-GB",
  INR: "en-IN",
  JPY: "ja-JP",
  CAD: "en-CA",
  AUD: "en-AU",
};

// LocalStorage key. Prefixed with `mado.` to keep the Matrix
// namespace clean across every module's persisted state.
const STORAGE_KEY = "mado.cost.currency.v1";

/** Where the displayed number came from. Drives the FX-receipt line
 *  so the user can tell "trust Microsoft" from "trust ECB". */
export type CostFormatSource =
  | "azure-native"    // Native billing currency straight from Cost Management
  | "azure-usd"       // Microsoft's own CostUSD, no re-conversion
  | "fx-converted"    // ECB rate applied — for currencies Microsoft doesn't provide
  | "unknown";        // No conversion needed / plain USD passthrough

interface CurrencyContextShape {
  currency: CurrencyCode;
  setCurrency: (c: CurrencyCode) => void;
  supported: CurrencyCode[];

  // FX metadata for the source-stamp / receipt UI.
  rates: FxRates | null;
  loading: boolean;
  stub: boolean;
  stubReason: string;
  fetchedAt: string;      // ISO or "" while loading

  // Convert + format helpers. Both accept a base-USD value.
  convert: (usdValue: number) => number;
  format: (usdValue: number, opts?: { decimals?: number }) => string;

  /** Format a cost with the smartest available source, in this order:
   *
   *   1. Picker matches billing currency + native given → use native
   *      directly (Microsoft's own number, matches Portal to the paise).
   *   2. Picker is USD + a USD value is given → use it directly
   *      (Cost Management's CostUSD, Microsoft's own conversion).
   *   3. Otherwise → convert USD → picker via ECB rates.
   *
   *   Returns both the formatted string AND the source, so the UI can
   *   render a truthful FX-receipt line ("from Azure" vs "via ECB"). */
  formatCost: (opts: {
    usd: number;
    native?: number;
    billingCurrency?: string;
    decimals?: number;
  }) => { text: string; source: CostFormatSource };
}

const CurrencyContext = createContext<CurrencyContextShape | null>(null);

// Read the initial selection: URL query param wins, then
// localStorage, then default to USD.
function readInitialCurrency(): CurrencyCode {
  if (typeof window === "undefined") return "USD";
  try {
    const url = new URLSearchParams(window.location.search).get("currency");
    if (url && isSupported(url)) return url as CurrencyCode;
  } catch { /* URL parse failure — ignore */ }
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && isSupported(saved)) return saved as CurrencyCode;
  } catch { /* Safari private mode etc. — ignore */ }
  return "USD";
}

function isSupported(code: string): boolean {
  return ["USD", "EUR", "GBP", "INR", "JPY", "CAD", "AUD"].includes(code.toUpperCase());
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [currency, setCurrencyState] = useState<CurrencyCode>(readInitialCurrency);
  const [rates, setRates] = useState<FxRates | null>(null);
  const [loading, setLoading] = useState(true);

  // Fetch rates on mount. Errors fall through — the endpoint has
  // its own stub-fallback ladder so we shouldn't hit this often.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    getFxRates()
      .then((r) => { if (alive) { setRates(r); setLoading(false); } })
      .catch(() => { if (alive) { setRates(null); setLoading(false); } });
    return () => { alive = false; };
  }, []);

  // Persist selection every time it changes.
  const setCurrency = useCallback((c: CurrencyCode) => {
    setCurrencyState(c);
    try {
      window.localStorage.setItem(STORAGE_KEY, c);
    } catch { /* private mode */ }
  }, []);

  // Convert USD → selected currency. Returns the USD value verbatim
  // when the rate isn't loaded yet — better a "USD number in an INR
  // view" for 200ms than NaN.
  const convert = useCallback((usdValue: number): number => {
    if (!rates || !isFinite(usdValue)) return usdValue;
    const rate = rates.rates?.[currency];
    if (typeof rate !== "number" || !isFinite(rate)) return usdValue;
    return usdValue * rate;
  }, [rates, currency]);

  // Format the converted number using the currency-appropriate locale
  // + symbol. Default 0 decimals (matches the existing `usd()` helper
  // the module uses); callers pass `decimals: 2` when a cent-level
  // number is meaningful (e.g. the receipt drawer).
  const format = useCallback((usdValue: number, opts?: { decimals?: number }): string => {
    const converted = convert(usdValue);
    const decimals = opts?.decimals ?? 0;
    try {
      return new Intl.NumberFormat(CURRENCY_LOCALES[currency] ?? "en-US", {
        style: "currency",
        currency,
        maximumFractionDigits: decimals,
        minimumFractionDigits: decimals,
      }).format(converted);
    } catch {
      // Locale/currency mismatch — degrade to a plain-number string
      // with the currency code prefix.
      return `${currency} ${converted.toFixed(decimals)}`;
    }
  }, [convert, currency]);

  // formatCost — the smart cost formatter. Prefers Microsoft's own
  // numbers over ECB conversion (which was drifting on the demo).
  // See CurrencyContextShape.formatCost above for the priority order.
  const formatCost = useCallback((opts: {
    usd: number; native?: number; billingCurrency?: string; decimals?: number;
  }): { text: string; source: CostFormatSource } => {
    const decimals = opts.decimals ?? 0;
    const billingCurrency = (opts.billingCurrency || "").toUpperCase();
    const formatIntl = (value: number, code: string): string => {
      try {
        return new Intl.NumberFormat(
          CURRENCY_LOCALES[code as CurrencyCode] ?? "en-US",
          { style: "currency", currency: code, maximumFractionDigits: decimals, minimumFractionDigits: decimals },
        ).format(value);
      } catch {
        return `${code} ${value.toFixed(decimals)}`;
      }
    };

    // Case 1 — picker matches billing currency, native provided.
    // Direct display. Portal-exact to the paise.
    if (billingCurrency && billingCurrency === currency && typeof opts.native === "number" && opts.native > 0) {
      return { text: formatIntl(opts.native, currency), source: "azure-native" };
    }
    // Case 2 — picker is USD and a USD value is present. That value
    // comes from Microsoft's CostUSD column; no re-conversion needed.
    if (currency === "USD" && opts.usd > 0) {
      return { text: formatIntl(opts.usd, "USD"), source: "azure-usd" };
    }
    // Case 3 — everything else: convert USD → picker via ECB rate.
    // This is the only case where we're combining Microsoft's data
    // with a third-party rate; the FX-receipt strip labels it.
    return { text: format(opts.usd, { decimals }), source: "fx-converted" };
  }, [currency, format]);

  const value = useMemo<CurrencyContextShape>(() => {
    const supported = (rates?.supported ?? ["USD", "EUR", "GBP", "INR", "JPY", "CAD", "AUD"]) as CurrencyCode[];
    return {
      currency, setCurrency, supported,
      rates, loading,
      stub: rates?.stub ?? false,
      stubReason: rates?.stub_reason ?? "",
      fetchedAt: rates?.fetched_at ?? "",
      convert, format, formatCost,
    };
  }, [currency, setCurrency, rates, loading, convert, format, formatCost]);

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

/** Access the currency context. Throws when used outside a
 *  `<CurrencyProvider>` — surfaces the setup mistake early rather
 *  than silently rendering USD everywhere. */
export function useCurrency(): CurrencyContextShape {
  const ctx = useContext(CurrencyContext);
  if (!ctx) {
    throw new Error("useCurrency() must be called inside <CurrencyProvider>");
  }
  return ctx;
}
