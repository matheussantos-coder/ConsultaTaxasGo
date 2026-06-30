export function JsonDisclosure({
  title,
  value
}: {
  title: string;
  value: unknown;
}) {
  return (
    <details className="ui-disclosure group">
      <summary className="cursor-pointer list-none text-sm font-medium text-ink">
        <span className="inline-flex items-center gap-2">
          <span>{title}</span>
          <span className="text-xs text-ink/50 group-open:hidden">Abrir</span>
          <span className="hidden text-xs text-ink/50 group-open:inline">Fechar</span>
        </span>
      </summary>
      <pre className="mt-3 overflow-x-auto rounded-xl bg-shell px-3 py-3 text-xs leading-6 text-ink/70">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}
