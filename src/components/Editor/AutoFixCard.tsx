import { Check, CircleCheck, Copy, Undo2, Wand2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../../hooks/useAppStore';
import { asPlannedFix, groupFixes, type FixGroup } from '../../parsers/json/repair';
import { autoFixApplies, autoFixJson, previewAutoFix, revealDiagnostic, undoAutoFix } from '../../services/controller';
import { editors } from '../../services/editorRegistry';
import { copyText } from '../../services/files';
import { cx, Kbd } from '../common/ui';

const MAX_ROWS = 3;
const SUCCESS_MS = 12_000;

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function FixList({ groups, planned }: { groups: FixGroup[]; planned: boolean }) {
  const shown = groups.slice(0, MAX_ROWS);
  const rest = groups.slice(MAX_ROWS).reduce((n, g) => n + g.count, 0);
  return (
    <ul className="mt-2 space-y-0.5">
      {shown.map((g) => (
        <li key={g.message}>
          <button
            type="button"
            disabled={!planned}
            onClick={() => editors.reveal(g.lines[0], 1)}
            title={planned ? `Show line ${g.lines[0]}` : undefined}
            className={cx('group flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12px]', planned && 'hover:bg-surface-3')}
          >
            {planned ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-2" /> : <Check size={12} className="shrink-0 text-success" />}
            <span className="min-w-0 flex-1 truncate text-text/90">{planned ? asPlannedFix(g.message) : g.message}</span>
            {g.count > 1 && <span className="shrink-0 rounded bg-surface-3 px-1 font-mono text-[10.5px] text-muted">×{g.count}</span>}
            {planned && <span className="shrink-0 font-mono text-[10.5px] text-faint group-hover:text-accent">Ln {g.lines[0]}</span>}
          </button>
        </li>
      ))}
      {rest > 0 && <li className="px-1.5 pt-0.5 text-[11px] text-faint">+ {plural(rest, 'more fix')}</li>}
    </ul>
  );
}

function CardShell({ tone, icon, title, subtitle, onClose, children }: { tone: 'magic' | 'success' | 'neutral'; icon: React.ReactNode; title: React.ReactNode; subtitle?: React.ReactNode; onClose: () => void; children?: React.ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center px-4">
      <div role="status" data-tone={tone} className="fx-fix-card fx-rise pointer-events-auto w-full max-w-[440px] rounded-xl border border-border-strong p-3 shadow-panel">
        <div className="flex items-start gap-2.5">
          <div className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', tone === 'success' ? 'bg-success-soft text-success' : tone === 'magic' ? 'fx-magic' : 'bg-surface-3 text-muted')}>{icon}</div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold leading-tight text-text">{title}</div>
            {subtitle && <div className="mt-0.5 text-[11.5px] leading-snug text-muted">{subtitle}</div>}
          </div>
          <button type="button" aria-label="Dismiss" onClick={onClose} className="-mr-1 -mt-1 rounded-md p-1 text-faint hover:bg-surface-3 hover:text-text">
            <X size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Floating card over the input editor. While the JSON has errors it previews
 * what Auto-fix will change; right after a fix it lists what changed, with Undo.
 */
export function AutoFixCard() {
  const analysis = useAppStore((s) => s.analysis);
  const formatMode = useAppStore((s) => s.formatMode);
  const docVersion = useAppStore((s) => s.docVersion);
  const last = useAppStore((s) => s.lastAutoFix);
  const set = useAppStore((s) => s.set);
  const [dismissed, setDismissed] = useState(false);

  const errors = analysis?.validation.counts.error ?? 0;
  const applies = autoFixApplies(analysis, formatMode);
  const broken = applies && errors > 0;
  const showSuccess = !!last && last.docVersion === docVersion;

  // Ask again once the document has been valid (or empty) in between.
  useEffect(() => {
    if (errors === 0) setDismissed(false);
  }, [errors]);

  // The success card fades out on its own.
  useEffect(() => {
    if (!showSuccess) return;
    const t = setTimeout(() => set({ lastAutoFix: null }), SUCCESS_MS);
    return () => clearTimeout(t);
  }, [showSuccess, set]);

  // Dry run on every new analysis of a broken document (cheap: one linear pass, skipped above 1 MB).
  const preview = useMemo(() => (broken ? previewAutoFix() : null), [broken, analysis]);
  const planned = useMemo(() => (preview?.ok ? groupFixes(preview.fixes) : []), [preview]);

  if (showSuccess && last) {
    return (
      <CardShell
        tone="success"
        icon={<CircleCheck size={17} />}
        title={`Fixed ${plural(last.total, 'issue')} — valid JSON now`}
        subtitle="Everything else was left exactly as it was."
        onClose={() => set({ lastAutoFix: null })}
      >
        <FixList groups={last.fixes} planned={false} />
        <div className="mt-2.5 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              copyText(editors.getInput()).then(
                () => useAppStore.getState().toast('success', 'Copied the fixed JSON to the clipboard.'),
                () => useAppStore.getState().toast('error', 'Copy failed: clipboard permission was denied.'),
              )
            }
            className="fx-magic inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-semibold"
          >
            <Copy size={13} /> Copy fixed JSON
          </button>
          <button type="button" onClick={() => undoAutoFix()} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border-strong bg-surface-3 px-2.5 text-[12px] text-text hover:bg-elevated">
            <Undo2 size={13} /> Undo
          </button>
          <span className="ml-auto text-[11px] text-faint">
            <Kbd>Ctrl Z</Kbd> also undoes it
          </span>
        </div>
      </CardShell>
    );
  }

  if (!broken || dismissed) return null;

  const firstError = analysis?.validation.diagnostics.find((d) => d.severity === 'error');
  const cantFix = preview && !preview.ok;
  // The validator also reports follow-on errors after the first break, so describe the
  // changes Auto-fix will make rather than echoing the raw error count.
  return (
    <CardShell
      tone={cantFix ? 'neutral' : 'magic'}
      icon={<Wand2 size={16} />}
      title="This JSON isn’t valid"
      subtitle={
        cantFix
          ? 'Auto-fix can’t repair this one safely. Jump to the problem to fix it by hand.'
          : preview
            ? `Auto-fix can repair it with ${plural(preview.fixes.length, 'change')}:`
            : 'Auto-fix can try to repair it in one step.'
      }
      onClose={() => setDismissed(true)}
    >
      {planned.length > 0 && <FixList groups={planned} planned />}
      <div className="mt-2.5 flex items-center gap-1.5">
        {!cantFix && (
          <button type="button" onClick={() => autoFixJson()} className="fx-magic inline-flex h-7 items-center gap-1.5 rounded-md border px-3 text-[12px] font-semibold">
            <Wand2 size={13} /> Auto-fix JSON
          </button>
        )}
        {firstError && (
          <button
            type="button"
            onClick={() => {
              revealDiagnostic(firstError);
              set({ bottomOpen: true, bottomTab: 'problems' });
            }}
            className="inline-flex h-7 items-center rounded-md border border-border-strong bg-surface-3 px-2.5 text-[12px] text-text hover:bg-elevated"
          >
            {cantFix ? 'Show the problem' : 'Review first'}
          </button>
        )}
        {!cantFix && (
          <span className="ml-auto hidden text-[11px] text-faint sm:inline">
            <Kbd>Shift Alt R</Kbd>
          </span>
        )}
      </div>
    </CardShell>
  );
}
