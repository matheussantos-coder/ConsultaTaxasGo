import { PropsWithChildren } from "react";

export function Card({ children }: PropsWithChildren) {
  return (
    <div className="ui-panel p-6">
      {children}
    </div>
  );
}
