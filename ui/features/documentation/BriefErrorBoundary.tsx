// Local error boundary around the Executive Brief.
//
// React 19 + a lot of cross-module data assembly (cost + scan +
// policy overrides + html-to-image + pdfmake + canvas embed) gives
// us many chances to render a non-primitive as a JSX child. The
// boundary catches "Objects are not valid as a React child" et al,
// renders a friendly fallback, and surfaces the component stack so
// we can diagnose without losing the rest of the Documentation
// module. The Markdown pack + PDF buttons stay usable because the
// boundary lives BELOW the action bar in ExecutiveBrief.

import { Component, type ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Card, CardContent } from "../../components/ui/card";
import { Button } from "../../components/ui/button";

interface Props { children: ReactNode }
interface State { error: Error | null; info: string | null }

export class BriefErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null };

  static getDerivedStateFromError(error: Error): State {
    return { error, info: null };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    // Stash the stack so the fallback can show which component crashed.
    this.setState({ error, info: info.componentStack ?? null });
    if (typeof console !== "undefined") {
      console.error("[matrix:brief]", error);
      if (info.componentStack) console.error("[matrix:brief] component stack:", info.componentStack);
    }
  }

  reset = () => this.setState({ error: null, info: null });

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <Card className="border-status-fail/40 bg-status-fail/5">
        <CardContent className="p-5 flex flex-col gap-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-status-fail shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">The Brief crashed — but your data is fine.</div>
              <div className="text-xs text-muted-foreground mt-1">
                Most often this means a piece of data has an unexpected shape (e.g. a stale architecture loaded from
                localStorage that pre-dates a schema change). Click <span className="font-medium">Retry</span>; if it
                fails again, copy the stack below and ping engineering.
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={this.reset}>
              <RefreshCw className="h-3.5 w-3.5" /> Retry
            </Button>
          </div>
          <div className="rounded-md border border-border bg-card/60 p-3 text-[11px] font-mono text-status-fail whitespace-pre-wrap break-words">
            {this.state.error.name}: {this.state.error.message}
          </div>
          {this.state.info && (
            <details className="text-[10px] text-muted-foreground">
              <summary className="cursor-pointer hover:text-foreground">Component stack</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words font-mono">{this.state.info}</pre>
            </details>
          )}
        </CardContent>
      </Card>
    );
  }
}
