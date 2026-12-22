// Inline comments thread — drops in at the bottom of an entity-detail
// drawer, a finding card, or any other "thing the user can talk
// about." Pinned to a stable targetRef (see lib/comments.ts).
//
// Three responsibilities:
//   1. Render the list (newest-first), with rich @-mention chips,
//      author + relative timestamp, resolve / delete affordances.
//   2. Show a composer textarea with an inline @-popover that
//      filters team-mock as the user types `@…`.
//   3. Fire a notification when a known handle is mentioned, so the
//      bell badge increments end-to-end.
import { useMemo, useRef, useState } from "react";
import { MessageSquare, Send, Check, Trash2, AtSign, X } from "lucide-react";
import { Button } from "../ui/button";
import { useToast } from "../ui/toast";
import {
  addComment, removeComment, resolveComment, useComments, relativeTs,
  type Comment,
} from "../../lib/comments";
import { TEAM_MEMBERS, findMember, searchMembers, TINT_BG, type TeamMember } from "../../lib/team-mock";
import { pushNotification } from "../../features/notifications/notifications-store";
import { useSession } from "../../features/auth/auth-store";

interface CommentsThreadProps {
  targetRef: string;
  /** Short headline shown above the thread (e.g. "Comments · Public storage exposed"). */
  title?: string;
  /** Optional notification link the bell click should route to —
   *  e.g. the entity drawer or the finding's permalink. */
  notifyLink?: string;
}

export function CommentsThread({ targetRef, title = "Comments", notifyLink }: CommentsThreadProps) {
  const comments = useComments(targetRef);
  const session = useSession();
  const toast = useToast();
  // Author falls back to "You" if AuthGate hasn't populated yet —
  // happens only in dev / test paths.
  const author = session?.name || session?.email || "You";

  const [body, setBody] = useState("");
  // Local @-popover state. Anchor + filter live here so the textarea
  // stays the input source of truth; we just snoop the cursor.
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const filteredMembers = useMemo(
    () => (mentionQuery === null ? [] : searchMembers(mentionQuery).slice(0, 5)),
    [mentionQuery],
  );

  const onChange = (next: string) => {
    setBody(next);
    // Detect "@…" at the end of the current word — start the popover
    // when the user types `@` followed by zero or more identifier
    // characters with no whitespace.
    const tail = next.match(/(?:^|\s)@([A-Za-z0-9_-]*)$/);
    setMentionQuery(tail ? tail[1] : null);
  };

  const insertMention = (m: TeamMember) => {
    setBody((cur) => cur.replace(/(?:^|\s)@([A-Za-z0-9_-]*)$/, (whole) => {
      const lead = whole.startsWith("@") ? "" : whole.slice(0, whole.indexOf("@"));
      return `${lead}@${m.handle} `;
    }));
    setMentionQuery(null);
    taRef.current?.focus();
  };

  const submit = () => {
    const trimmed = body.trim();
    if (!trimmed) return;
    const c = addComment({ targetRef, author, body: trimmed });
    setBody("");
    setMentionQuery(null);
    // Mentions create a notification per known handle. Mock backend:
    // they all land in the same inbox (the current user's), which is
    // a faithful preview of the real fan-out when SSO ships.
    for (const handle of c.mentions) {
      const m = findMember(handle);
      if (!m) continue;
      pushNotification({
        channel: "system",
        title: `${author} mentioned @${handle}`,
        body: trimmed.slice(0, 120) + (trimmed.length > 120 ? "…" : ""),
        link: notifyLink,
      });
    }
    if (c.mentions.length > 0) {
      toast.push({ kind: "info", title: "Mention posted", body: `Notified ${c.mentions.length} team member${c.mentions.length === 1 ? "" : "s"}.` });
    }
  };

  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4 mt-4">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1.5">
          <MessageSquare className="h-3 w-3" /> {title} · {comments.length}
        </h3>
        <div className="text-[10px] text-muted-foreground inline-flex items-center gap-1">
          <AtSign className="h-3 w-3" /> Use @ to mention teammates
        </div>
      </header>

      {/* Existing comments */}
      {comments.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {comments.map((c) => (
            <CommentRow key={c.id} comment={c} />
          ))}
        </ul>
      ) : (
        <div className="text-xs text-muted-foreground italic">No comments yet — start the thread.</div>
      )}

      {/* Composer */}
      <div className="relative">
        <textarea
          ref={taRef}
          value={body}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Add a comment… use @ to mention someone"
          rows={3}
          className="w-full resize-y rounded-md border border-border bg-background p-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-status-purple/40"
          onKeyDown={(e) => {
            // ⌘/Ctrl-Enter submits — convention from every chat app.
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              submit();
            }
            if (e.key === "Escape") setMentionQuery(null);
          }}
        />

        {/* @-popover. Anchored under the textarea so it's always
            reachable even when the textarea is at the page bottom. */}
        {mentionQuery !== null && filteredMembers.length > 0 && (
          <div className="absolute left-0 right-0 top-full mt-1 z-10 rounded-md border border-border bg-card shadow-lg overflow-hidden">
            <div className="px-3 py-1.5 border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground inline-flex items-center gap-1">
              <AtSign className="h-3 w-3" /> Mention
            </div>
            <ul>
              {filteredMembers.map((m) => (
                <li key={m.handle}>
                  <button
                    type="button"
                    onClick={() => insertMention(m)}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-secondary transition-colors"
                  >
                    <span className={`h-7 w-7 rounded-full shrink-0 inline-flex items-center justify-center text-[10px] font-semibold ${TINT_BG[m.tint]}`}>
                      {m.name.split(" ").map((s) => s[0]).join("").slice(0, 2)}
                    </span>
                    <span className="flex-1 min-w-0">
                      <span className="text-sm font-medium block truncate">@{m.handle}</span>
                      <span className="text-[11px] text-muted-foreground block truncate">{m.name} · {m.role}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
          <span>Posting as <span className="font-medium text-foreground/80">{author}</span></span>
          <Button size="sm" onClick={submit} disabled={!body.trim()}>
            <Send className="h-3 w-3" /> Post
          </Button>
        </div>
      </div>
    </section>
  );
}

// ── Single comment row ──────────────────────────────────────────────────
function CommentRow({ comment }: { comment: Comment }) {
  const onResolve = () => resolveComment(comment.id, !comment.resolved);
  const onDelete = () => {
    if (!confirm("Delete this comment?")) return;
    removeComment(comment.id);
  };
  return (
    <li className={`rounded-md border p-3 flex flex-col gap-2 ${comment.resolved ? "border-status-pass/30 bg-status-pass/5" : "border-border bg-card"}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium">
          {comment.author}{" "}
          <span className="text-muted-foreground font-normal">· {relativeTs(comment.createdAt)}</span>
          {comment.resolved && (
            <span className="ml-2 text-[10px] uppercase tracking-wider text-status-pass inline-flex items-center gap-1">
              <Check className="h-2.5 w-2.5" /> Resolved
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={onResolve}
            className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            title={comment.resolved ? "Reopen" : "Mark resolved"}
          >
            {comment.resolved ? <X className="h-3 w-3" /> : <Check className="h-3 w-3" />}
            {comment.resolved ? "Reopen" : "Resolve"}
          </button>
          <button
            onClick={onDelete}
            className="text-[11px] text-muted-foreground hover:text-status-fail inline-flex items-center gap-1"
            title="Delete"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </div>
      <div className="text-sm leading-relaxed">{renderBody(comment.body)}</div>
    </li>
  );
}

/** Render comment body with @mentions as chips. Plain text otherwise;
 *  full Markdown is overkill for inline threads. */
function renderBody(body: string): React.ReactNode {
  const tokens = body.split(/(\s+)/);
  return tokens.map((t, i) => {
    const m = t.match(/^@([A-Za-z0-9_-]+)$/);
    if (!m) return <span key={i}>{t}</span>;
    const member = findMember(m[1]);
    if (!member) return <span key={i} className="text-muted-foreground">{t}</span>;
    return (
      <span
        key={i}
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-xs font-medium ${TINT_BG[member.tint]}`}
        title={`${member.name} · ${member.role}`}
      >
        @{member.handle}
      </span>
    );
  });
}

// Re-export for the convenience of consumers that only need the type.
export type { TeamMember };
export { TEAM_MEMBERS };
