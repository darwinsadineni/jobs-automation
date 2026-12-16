import { LayoutDashboard, ListChecks, Send, Rocket, Radar, BarChart3, FileText, Files, Settings, CalendarClock, ScanSearch, ClipboardCheck, FolderOpen, Inbox, Activity, Briefcase, KeyRound } from "lucide-react";
import type { ComponentType, SVGProps } from "react";

// Single source of truth for the app's primary destinations — shared by the
// desktop sidebar and the mobile nav so they can never drift.
export type NavItem = {
  href: string;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  chip?: string;
  /** Heading shown above this item in the sidebar (starts a group). */
  section?: string;
};

// Local fork: the job-search flow comes first, in order (scan → evaluate →
// apply → track); everything else sits under "More".
export const NAV_ITEMS: NavItem[] = [
  { href: "/scanner", label: "1 · Job Scanner", icon: ScanSearch },
  { href: "/evaluation", label: "2 · Jobs for evaluation", icon: ClipboardCheck },
  { href: "/autoapply", label: "3 · Auto apply", icon: Rocket },
  { href: "/pipeline", label: "4 · Tracker", icon: ListChecks },
  { href: "/email", label: "5 · Email login", icon: Inbox },
  { href: "/application-analytics", label: "6 · Application analytics", icon: Activity },
  { href: "/accounts", label: "Accounts", icon: KeyRound },
  { href: "/linkedin", label: "LinkedIn jobs", icon: Briefcase },
  { href: "/resumes", label: "My resumes", icon: FolderOpen },
  { href: "/", label: "Today", icon: LayoutDashboard, section: "More" },
  { href: "/scheduled-scans", label: "Scheduled scans", icon: CalendarClock },
  { href: "/portals", label: "Portals", icon: Radar },
  { href: "/followups", label: "Follow-ups", icon: Send },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/cv", label: "CV", icon: FileText },
  { href: "/documents", label: "Documents", icon: Files },
  { href: "/config", label: "Config", icon: Settings },
];

export function visibleNavItems(followupsEnabled: boolean): NavItem[] {
  return followupsEnabled ? NAV_ITEMS : NAV_ITEMS.filter((item) => item.href !== "/followups");
}

export function isActivePath(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname.startsWith(href);
}
