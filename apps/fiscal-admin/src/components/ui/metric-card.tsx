import type { ReactNode } from "react";
import { SoftPanel } from "./panel";

export function MetricCard({
  title,
  value,
  detail,
  accent
}: {
  title: string;
  value: ReactNode;
  detail: string;
  accent?: ReactNode;
}) {
  return (
    <SoftPanel className="flex min-h-[152px] flex-col justify-between p-5">
      <div className="flex items-start justify-between gap-3">
        <p className="max-w-[12rem] text-[12px] font-semibold tracking-[-0.01em] text-ink/75">{title}</p>
        {accent}
      </div>
      <div className="space-y-2">
        <p className="text-4xl font-semibold leading-none tracking-[-0.05em] text-ink">{value}</p>
        <p className="text-sm leading-5 text-ink/65">{detail}</p>
      </div>
    </SoftPanel>
  );
}
