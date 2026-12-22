// Mock team roster — populates the @-mention popover until real
// identity + directory integration lands (Q2 alongside SSO). Stable
// stand-ins keep the comments demo believable without inviting the
// user to add fake teammates.
//
// Five demo users covering the obvious cross-functional shapes: a
// platform engineer, a data engineer, an SRE, a security lead, and
// the founder so the user always has a recognisable "myself" entry.
export interface TeamMember {
  handle: string;       // @-mention key, lowercase, no spaces
  name: string;
  role: string;
  email: string;
  /** Tone hint for the chip color — keeps the avatar fallback diverse. */
  tint: "purple" | "info" | "pass" | "warning" | "fail";
}

export const TEAM_MEMBERS: TeamMember[] = [
  { handle: "alex",      name: "Alex Rivera",     role: "Founder",            email: "alex.rivera@northwindtech.com",  tint: "purple" },
  { handle: "priya",     name: "Priya Sharma",    role: "Platform engineer",  email: "priya.sharma@example.com",      tint: "info" },
  { handle: "noah",      name: "Noah Chen",       role: "Data engineer",      email: "noah.chen@example.com",         tint: "pass" },
  { handle: "amelia",    name: "Amelia Park",     role: "SRE lead",            email: "amelia.park@example.com",       tint: "warning" },
  { handle: "raj",       name: "Raj Patel",       role: "Security lead",       email: "raj.patel@example.com",         tint: "fail" },
];

/** Lookup a member by handle. Returns undefined when the handle was
 *  invented (e.g. user typed @unknown). The thread renders unknown
 *  handles as plain text so we don't pretend they're real users. */
export function findMember(handle: string): TeamMember | undefined {
  const h = handle.toLowerCase().replace(/^@/, "");
  return TEAM_MEMBERS.find((m) => m.handle === h);
}

/** Substring match against handle + name + role — feeds the
 *  @-popover's filter. Returns members in insertion order so the
 *  founder is always first when there's no query. */
export function searchMembers(q: string): TeamMember[] {
  const needle = q.toLowerCase().trim();
  if (!needle) return TEAM_MEMBERS;
  return TEAM_MEMBERS.filter((m) =>
    m.handle.toLowerCase().includes(needle)
    || m.name.toLowerCase().includes(needle)
    || m.role.toLowerCase().includes(needle),
  );
}

export const TINT_BG: Record<TeamMember["tint"], string> = {
  purple:  "bg-status-purple/15 text-status-purple",
  info:    "bg-status-info/15 text-status-info",
  pass:    "bg-status-pass/15 text-status-pass",
  warning: "bg-status-warning/15 text-status-warning",
  fail:    "bg-status-fail/15 text-status-fail",
};
