"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AuthGuard } from "../../components/auth-guard";
import { SessionBootstrap } from "../../components/session-bootstrap";

const links = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/consultas", label: "Consultas" },
  { href: "/clientes", label: "Clientes" },
  { href: "/providers", label: "Providers" },
  { href: "/observabilidade", label: "Observabilidade" }
];

export default function ProtectedLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();

  return (
    <AuthGuard>
      <SessionBootstrap>
        <div className="min-h-screen bg-[radial-gradient(circle_at_top_left,_rgba(209,123,15,0.16),_transparent_25%),linear-gradient(180deg,#f5efe4_0%,#fdfbf6_100%)]">
          <div className="mx-auto grid min-h-screen max-w-7xl grid-cols-1 gap-6 p-6 lg:grid-cols-[260px_1fr]">
            <aside className="rounded-[2rem] border border-ink/10 bg-white/80 p-6 shadow-lg shadow-ink/5 backdrop-blur">
              <p className="text-xs uppercase tracking-[0.3em] text-moss">Fiscal Control</p>
              <h1 className="mt-3 text-2xl font-semibold">Execution Core</h1>
              <nav className="mt-10 space-y-2">
                {links.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    className={`block rounded-2xl px-4 py-3 text-sm transition ${
                      pathname === link.href
                        ? "bg-ink text-white"
                        : "bg-shell text-ink hover:bg-ember hover:text-white"
                    }`}
                  >
                    {link.label}
                  </Link>
                ))}
              </nav>
            </aside>
            <main className="rounded-[2rem] border border-ink/10 bg-white/80 p-6 shadow-lg shadow-ink/5 backdrop-blur">
              {children}
            </main>
          </div>
        </div>
      </SessionBootstrap>
    </AuthGuard>
  );
}
