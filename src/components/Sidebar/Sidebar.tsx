import { ArrowRightLeft, ChevronDown, ChevronRight, CircleCheck, CircleX, FileUp, FlaskConical, History, Minimize2, Search, ShieldCheck, Sparkles, Star, Trash2, Wand2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { DESCRIPTORS, formatsByCategory } from '../../engines/catalog';
import { useAppStore, type HistoryEntry } from '../../hooks/useAppStore';
import { loadSample, restoreSnapshot, setFormatMode } from '../../services/controller';
import { CATEGORY_LABELS, type FormatCategory, type FormatId } from '../../types/formats';
import { formatBytes } from '../../utils/text';
import { CATEGORY_ICONS, FormatIcon } from '../common/brand';
import { cx, IconButton, Tooltip } from '../common/ui';

function timeAgo(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const ACTION_ICONS = { beautify: Sparkles, minify: Minimize2, convert: ArrowRightLeft, validate: ShieldCheck, open: FileUp, autofix: Wand2 };

function FormatRow({ id, active, detected, favorite }: { id: FormatId; active: boolean; detected: boolean; favorite: boolean }) {
  const d = DESCRIPTORS[id];
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const limited = d.support !== 'full';
  return (
    <div className={cx('group flex h-7 items-center gap-2 rounded-md pl-2 pr-0.5 text-[12.5px] transition-colors', active ? 'bg-accent-soft text-text' : 'text-muted hover:bg-surface-3 hover:text-text')}>
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 text-left"
        onClick={() => setFormatMode(id)}
        title={`${d.name}: ${d.description}${limited ? '\nLimited support: some actions are not available.' : ''}\n\nClick to always treat the input as ${d.name}.`}
      >
        <FormatIcon id={id} className={active ? 'text-accent' : 'text-faint group-hover:text-muted'} />
        <span className="truncate">{d.name.length > 16 ? d.short : d.name}</span>
        {detected && <span className="shrink-0 rounded bg-accent/15 px-1 text-[9.5px] font-medium uppercase tracking-wide text-accent">detected</span>}
        {limited && !detected && <span className="shrink-0 text-[10px] text-faint">limited</span>}
      </button>
      <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <IconButton size="xs" label={`Load ${d.name} sample`} onClick={() => loadSample(id)}>
          <FlaskConical size={12} />
        </IconButton>
        <IconButton size="xs" label={favorite ? 'Remove from favorites' : 'Add to favorites'} onClick={() => toggleFavorite(id)}>
          <Star size={12} className={favorite ? 'fill-warning text-warning' : ''} />
        </IconButton>
      </span>
    </div>
  );
}

function HistoryRow({ e }: { e: HistoryEntry }) {
  const Icon = ACTION_ICONS[e.action];
  const persist = useAppStore((s) => s.settings.persistWorkspace);
  const restorable = !!e.snapshotId && persist;
  const content = (
    <button
      type="button"
      disabled={!restorable}
      onClick={() => restorable && void restoreSnapshot(e.snapshotId!)}
      className={cx('flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-[11.5px]', restorable ? 'hover:bg-surface-3' : 'cursor-default')}
    >
      <Icon size={13} className={cx('mt-0.5 shrink-0', e.ok ? 'text-faint' : 'text-error')} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-text">{e.summary}</span>
        <span className="block text-[10.5px] text-faint">
          {timeAgo(e.time)} · {formatBytes(e.inputBytes)}
          {e.durationMs !== undefined && ` · ${Math.round(e.durationMs)} ms`}
        </span>
      </span>
      {e.ok ? <CircleCheck size={12} className="mt-0.5 shrink-0 text-success/70" /> : <CircleX size={12} className="mt-0.5 shrink-0 text-error/70" />}
    </button>
  );
  return restorable ? <Tooltip content="Restore this input">{content}</Tooltip> : content;
}

export function Sidebar() {
  const favorites = useAppStore((s) => s.favorites);
  const history = useAppStore((s) => s.history);
  const clearHistory = useAppStore((s) => s.clearHistory);
  const mode = useAppStore((s) => s.formatMode);
  const detected = useAppStore((s) => s.analysis?.formatId ?? null);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Partial<Record<FormatCategory | 'recent' | 'favorites', boolean>>>({});
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return formatsByCategory()
      .map((g) => ({ ...g, formats: g.formats.filter((d) => !q || d.name.toLowerCase().includes(q) || d.short.toLowerCase().includes(q) || d.extensions.some((e) => e.includes(q))) }))
      .filter((g) => g.formats.length);
  }, [query]);
  const toggle = (k: FormatCategory | 'recent' | 'favorites') => setCollapsed((c) => ({ ...c, [k]: !c[k] }));
  const header = (k: FormatCategory | 'recent' | 'favorites', label: string, Icon: typeof Star, count?: number) => (
    <button type="button" onClick={() => toggle(k)} className="flex w-full items-center gap-1.5 px-2 pb-0.5 pt-2.5 text-[10px] font-semibold uppercase tracking-wider text-faint hover:text-muted">
      {collapsed[k] ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
      <Icon size={12} />
      <span className="flex-1 text-left">{label}</span>
      {count !== undefined && <span className="font-mono normal-case">{count}</span>}
    </button>
  );

  return (
    <nav aria-label="Formats" className="flex h-full w-full flex-col bg-surface-2">
      <div className="p-1.5 pb-0">
        <label className="flex h-7 items-center gap-2 rounded-md border border-border bg-surface px-2 text-faint focus-within:border-accent">
          <Search size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search formats…" className="w-full bg-transparent text-[12.5px] text-text outline-none placeholder:text-faint" aria-label="Filter formats" />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {!query && (
          <button
            type="button"
            onClick={() => setFormatMode('auto')}
            title="FormatX recognises the format of whatever you paste. Pick a format below only if detection gets it wrong."
            className={cx('mt-1.5 flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors', mode === 'auto' ? 'bg-accent-soft text-text' : 'text-muted hover:bg-surface-3 hover:text-text')}
          >
            <Wand2 size={14} className={mode === 'auto' ? 'text-accent' : 'text-faint'} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{mode === 'auto' ? 'Auto-detect' : 'Auto-detect is off'}</span>
              <span className="block truncate text-[10.5px] text-faint">
                {mode === 'auto' ? (detected ? `Detected: ${DESCRIPTORS[detected].name}` : 'Paste data to detect it') : 'Click to turn it back on'}
              </span>
            </span>
          </button>
        )}
        {favorites.length > 0 && !query && (
          <section>
            {header('favorites', 'Favorites', Star)}
            {!collapsed.favorites && favorites.map((id) => <FormatRow key={`f-${id}`} id={id} active={mode === id} detected={mode === 'auto' && detected === id} favorite />)}
          </section>
        )}
        {groups.filter((g) => query || g.formats.some((d) => !favorites.includes(d.id))).map(({ category, formats }) => (
          <section key={category}>
            {header(category, CATEGORY_LABELS[category], CATEGORY_ICONS[category])}
            {!collapsed[category] && formats.filter((d) => query || !favorites.includes(d.id)).map((d) => <FormatRow key={d.id} id={d.id} active={mode === d.id} detected={mode === 'auto' && detected === d.id} favorite={favorites.includes(d.id)} />)}
          </section>
        ))}
        {!query && (
          <section>
            <div className="flex items-center">
              <div className="flex-1">{header('recent', 'Recent operations', History, history.length)}</div>
              {history.length > 0 && (
                <IconButton size="xs" label="Clear history" className="mt-2" onClick={() => clearHistory()}>
                  <Trash2 size={12} />
                </IconButton>
              )}
            </div>
            {!collapsed.recent && (history.length ? history.slice(0, 15).map((e) => <HistoryRow key={e.id} e={e} />) : <p className="px-2 py-1 text-[11.5px] text-faint">Beautify, minify or convert something to see it here.</p>)}
          </section>
        )}
      </div>
      <div className="truncate border-t border-border px-3 py-1.5 text-[10.5px] text-faint">
        {Object.keys(DESCRIPTORS).length} formats · hover to star or try a sample
      </div>
    </nav>
  );
}
