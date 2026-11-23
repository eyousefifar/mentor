import { BookOpen, Brain, Compass, ListChecks, MessageSquare, Sun, Moon } from "lucide-react";
import { MotionConfig } from "motion/react";
import { useEffect, useState } from "react";
import { Toaster } from "sonner";
import { ChatView } from "./views/ChatView";
import { DiscoverView } from "./views/DiscoverView";
import { JobsView } from "./views/JobsView";
import { MemoryView } from "./views/MemoryView";
import { SourcesView } from "./views/SourcesView";
import { useTheme } from "./theme";

const NAV = [
  { href: "#/", label: "Chat", testid: "nav-chat", Icon: MessageSquare },
  { href: "#/discover", label: "Discover", testid: "nav-discover", Icon: Compass },
  { href: "#/sources", label: "Sources", testid: "nav-sources", Icon: BookOpen },
  { href: "#/memory", label: "Memory", testid: "nav-memory", Icon: Brain },
  { href: "#/jobs", label: "Jobs", testid: "nav-jobs", Icon: ListChecks },
] as const;

function routeView(route: string) {
  if (route.startsWith("#/discover")) return <DiscoverView />;
  if (route.startsWith("#/sources")) return <SourcesView />;
  // #/memory and the Phase 5 debug alias render the same view
  if (route.startsWith("#/memory") || route.startsWith("#/debug/memory")) return <MemoryView />;
  if (route.startsWith("#/jobs")) return <JobsView />;
  return <ChatView />;
}

/**
 * Shell (docs/10): slim sidebar navigation, central view, dark default with
 * a light toggle. Toaster carries background failures (docs/10 errors);
 * MotionConfig honors prefers-reduced-motion.
 */
export default function App() {
  const [route, setRoute] = useState(window.location.hash);
  const { theme, toggle } = useTheme();

  useEffect(() => {
    const onHash = () => setRoute(window.location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const active = (href: string) =>
    href === "#/" ? route === "" || route === "#/" || route.startsWith("#/debug") : route.startsWith(href);

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-screen">
        <nav
          aria-label="Primary"
          className="flex w-44 shrink-0 flex-col gap-1 border-r border-line bg-surface px-3 py-4"
        >
          <p className="mb-4 px-2 text-sm font-medium tracking-wide text-ink">Mentor</p>
          {NAV.map(({ href, label, testid, Icon }) => (
            <a
              key={href}
              href={href}
              data-testid={testid}
              aria-current={active(href) ? "page" : undefined}
              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm transition-colors focus-visible:outline focus-visible:outline-accent ${
                active(href)
                  ? "bg-panel text-accent"
                  : "text-muted hover:bg-raised hover:text-ink"
              }`}
            >
              <Icon size={15} aria-hidden />
              {label}
            </a>
          ))}
          <button
            type="button"
            data-testid="theme-toggle"
            onClick={toggle}
            className="mt-auto flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-faint hover:text-ink focus-visible:outline focus-visible:outline-accent"
          >
            {theme === "dark" ? <Sun size={13} aria-hidden /> : <Moon size={13} aria-hidden />}
            {theme === "dark" ? "light mode" : "dark mode"}
          </button>
        </nav>
        <div className="min-w-0 flex-1">{routeView(route)}</div>
      </div>
      <Toaster theme={theme} position="bottom-right" duration={2600} />
    </MotionConfig>
  );
}
