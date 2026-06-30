import clsx from "clsx";
import type { ReactNode } from "react";

export function Panel({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return <section className={clsx("ui-surface", className)}>{children}</section>;
}

export function SoftPanel({
  children,
  className
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={clsx("ui-surface-muted", className)}>{children}</div>;
}
