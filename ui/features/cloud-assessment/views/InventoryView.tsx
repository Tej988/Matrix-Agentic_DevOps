// Inventory view — the table of every discovered resource for a
// chosen scan. Grouped by cloud → region → kind so a customer can
// scan their account once and see the whole footprint immediately.
//
// Phase 4 will add the Findings overlay (severity dots per row);
// Phase 5 adds a "Select for Terraform import" checkbox column.
import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import {
  Boxes, Search, X, RefreshCw, Cloud, Loader2, Globe, Lock,
  Database, Network, ServerCog, ShieldCheck, Sparkles,
} from "lucide-react";
import { Card, CardContent } from "../../../components/ui/card";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { listScans, getInventory } from "../../../lib/api/cloud-connect";
import type {
  ScanStatusInfo, ScanInventory, DiscoveredResource,
} from "../cloud-assessment-types";
import { EmptyState } from "../../../components/ui/empty-state";

const CLOUD_LABEL: Record<string, string> = { azure: "Azure", aws: "AWS" };

function kindToIcon(kind: string): React.ComponentType<{ className?: string }> {
  if (kind.includes("Network/")  || kind.includes("loadBalancers") || kind.includes("publicIP")) return Network;
  if (kind.includes("Storage/")  || kind.includes("Sql/")          || kind.includes("Cache/")    || kind.includes("DocumentDB/") || kind.includes("DBfor")) return Database;
  if (kind.includes("KeyVault")  || kind.includes("security")      || kind.includes("Firewall")  || kind.includes("ManagedIdentity")) return ShieldCheck;
  if (kind.includes("Container") || kind.includes("Web/")          || kind.includes("Compute/")  || kind.includes("ApiManagement")) return ServerCog;
  if (kind.includes("Cognitive")) return Sparkles;
  return Boxes;
}

export function InventoryView() {
  const { projectId = "" } = useParams<{ projectId: string }>();
  const [scans, setScans] = useState<ScanStatusInfo[]>([]);
  const [activeScanId, setActiveScanId] = useState<string | null>(null);
  const [inventory, setInventory] = useState<DiscoveredResource[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [regionFilter, setRegionFilter] = useState<string | null>(null);

  // On mount / project switch: pull scans, auto-pick the most recent.
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const ss = await listScans(projectId);
        if (cancelled) return;
        setScans(ss);
        const auto = ss[0];
        if (auto) {
          setActiveScanId(auto.id);
          const inv = await getInventory(projectId, auto.id);
          if (!cancelled) setInventory(inv.resources);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [projectId]);

  const onPickScan = async (id: string) => {
    setActiveScanId(id);
    setLoading(true);
    try {
      const inv = await getInventory(projectId, id);
      setInventory(inv.resources);
    } finally {
      setLoading(false);
    }
  };

  const filtered = useMemo(() => {
    let out = inventory;
    if (query.trim()) {
      const q = query.toLowerCase();
      out = out.filter((r) => r.name.toLowerCase().includes(q) || r.kind.toLowerCase().includes(q) || r.region.toLowerCase().includes(q));
    }
    if (regionFilter) out = out.filter((r) => r.region === regionFilter);
    return out;
  }, [inventory, query, regionFilter]);

  const regions = useMemo(() => Array.from(new Set(inventory.map((r) => r.region))).sort(), [inventory]);

  // Rollups per cloud + per region for the header chips.
  const stats = useMemo(() => {
    const byCloud: Record<string, number> = {};
    for (const r of inventory) byCloud[r.cloud] = (byCloud[r.cloud] ?? 0) + 1;
    return byCloud;
  }, [inventory]);

  const active = activeScanId ? scans.find((s) => s.id === activeScanId) : null;

  return (
    <div className="flex flex-col gap-5 max-w-6xl">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="h-10 w-10 rounded-md bg-status-purple/10 text-status-purple flex items-center justify-center shrink-0">
          <Boxes className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="text-xl font-semibold tracking-tight">Discovered inventory</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Every resource MATRIX found on your connected clouds. Click any row to see raw payload + tags. Phase 4 adds severity dots from the assessment; Phase 5 adds "Codify with Terraform import".
          </p>
        </div>
      </div>

      {/* Scan picker */}
      <Card><CardContent className="p-3 flex items-center gap-3 flex-wrap">
        <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Scan</span>
        {loading && !active ? (
          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
        ) : scans.length === 0 ? (
          <span className="text-xs text-muted-foreground">No scans yet — run one in the <span className="font-medium">Scans</span> tab.</span>
        ) : (
          <select
            value={activeScanId ?? ""}
            onChange={(e) => void onPickScan(e.target.value)}
            className="rounded-md border border-border bg-background px-2 py-1 text-xs font-mono"
          >
            {scans.map((s) => (
              <option key={s.id} value={s.id}>{s.id} · {new Date(s.started_at).toLocaleString()} · {s.resource_count} resources</option>
            ))}
          </select>
        )}
        <div className="flex-1" />
        {active && (
          <>
            {Object.entries(stats).map(([cloud, count]) => (
              <Badge key={cloud} variant="outline" className="text-[10px]">
                <Cloud className="h-2.5 w-2.5 mr-1" /> {CLOUD_LABEL[cloud] ?? cloud}: {count}
              </Badge>
            ))}
          </>
        )}
      </CardContent></Card>

      {!active ? null : (
        <>
          {/* Search + region filter */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 max-w-md">
              <Search className="h-3.5 w-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search name / kind / region…" className="pl-8 text-sm" />
              {query && (
                <button onClick={() => setQuery("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Region</span>
              {regions.map((r) => (
                <button key={r} onClick={() => setRegionFilter(regionFilter === r ? null : r)} className={`text-[10px] px-2 py-0.5 rounded-full border ${regionFilter === r ? "border-status-purple bg-status-purple text-white" : "border-border bg-background text-muted-foreground hover:text-foreground"}`}>
                  {r}
                </button>
              ))}
              {(regionFilter || query) && (
                <button onClick={() => { setRegionFilter(null); setQuery(""); }} className="text-[10px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                  <RefreshCw className="h-2.5 w-2.5" /> reset
                </button>
              )}
            </div>
          </div>

          {/* Table — rendered only when there's something to show.
              For the zero-row case we render the shared EmptyState in
              place of the table so screen-readers don't traverse an
              empty <tbody>. */}
          {filtered.length === 0 ? (
            <Card>
              <CardContent>
                <EmptyState
                  icon={Boxes}
                  title="No resources match your filters"
                  description={query || regionFilter
                    ? "Adjust the search query or region chip — the scan picked up everything that matched the connection scope."
                    : "Run a scan to inventory your connected cloud accounts."}
                  primaryAction={(query || regionFilter) ? { label: "Reset filters", onClick: () => { setRegionFilter(null); setQuery(""); }, leadingIcon: RefreshCw } : undefined}
                  compact
                />
              </CardContent>
            </Card>
          ) : (
          <Card><CardContent className="p-0 overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-[10px] uppercase tracking-wider text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="text-left font-medium px-3 py-2">Name</th>
                  <th className="text-left font-medium px-3 py-2 hidden sm:table-cell">Kind</th>
                  <th className="text-left font-medium px-3 py-2">Region</th>
                  <th className="text-left font-medium px-3 py-2 hidden md:table-cell">Network</th>
                  <th className="text-left font-medium px-3 py-2 hidden lg:table-cell">Tags</th>
                  <th className="text-left font-medium px-3 py-2 w-24">Posture</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => {
                  const KindIcon = kindToIcon(r.kind);
                  return (
                    <tr key={r.id} className="border-b border-border/60 transition-colors duration-150 ease-out hover:bg-secondary/40">
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <KindIcon className="h-3.5 w-3.5 text-status-purple shrink-0" />
                          <span className="font-medium truncate">{r.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-[11px] text-muted-foreground font-mono hidden sm:table-cell">{r.kind}</td>
                      <td className="px-3 py-2 text-xs">{r.region}</td>
                      <td className="px-3 py-2 text-xs hidden md:table-cell text-muted-foreground">
                        {r.vnet ? <span><span className="font-mono">{r.vnet}</span>{r.subnet && <span>/<span className="font-mono">{r.subnet}</span></span>}</span> : <span className="opacity-60">—</span>}
                      </td>
                      <td className="px-3 py-2 hidden lg:table-cell">
                        <div className="flex gap-1 flex-wrap">
                          {r.tags.slice(0, 3).map((t) => <Badge key={t.key} variant="outline" className="text-[10px]">{t.key}: {t.value}</Badge>)}
                          {r.tags.length > 3 && <span className="text-[10px] text-muted-foreground self-center">+{r.tags.length - 3}</span>}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex gap-1">
                          {r.public && <Badge variant="warning" className="text-[10px]" title="Public-facing"><Globe className="h-2.5 w-2.5" /></Badge>}
                          {r.encrypted === false && <Badge variant="fail" className="text-[10px]" title="Encryption-at-rest off"><Lock className="h-2.5 w-2.5" /></Badge>}
                          {r.encrypted === true && <Badge variant="pass" className="text-[10px]" title="Encrypted at rest"><Lock className="h-2.5 w-2.5" /></Badge>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent></Card>
          )}
          {filtered.length > 0 && (
            <div className="text-[10px] text-muted-foreground">
              Showing {filtered.length} of {inventory.length} discovered resources. Phase 4 will overlay risk + cost + compliance findings per row; Phase 5 adds a "Select for Terraform import" column.
            </div>
          )}
        </>
      )}
    </div>
  );
}
