import clsx from "clsx";
import type { ReactNode } from "react";

type BadgeTone = "default" | "primary" | "success" | "warning" | "danger" | "muted";

const toneClasses: Record<BadgeTone, string> = {
  default: "ui-badge",
  primary: "ui-badge ui-badge-primary",
  success: "ui-badge ui-badge-success",
  warning: "ui-badge ui-badge-warning",
  danger: "ui-badge ui-badge-danger",
  muted: "ui-badge ui-badge-muted"
};

export function Badge({
  children,
  tone = "default",
  className
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return <span className={clsx(toneClasses[tone], className)}>{children}</span>;
}
