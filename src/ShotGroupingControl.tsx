import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LearningReferenceVideo } from './LearningVideoEditor';
import { learningShotRows } from './learningShotRows';
import { LearningClipPlayer } from './LearningClipPlayer';
import { learningVideoDurationTimecode, learningVideoTimecode } from './learningVideoTimecode';
import type { AutomaticProposal, AutomaticAnalysis } from './learningAutomaticGrouping';
import { activeShotGrouping, buildShotGrouping, durationGroupRanges, groupingLabels, shotSourceSignature, validateGroupRanges, type GroupDurationLimit, type GroupRange, type ShotGrouping, type ShotGroupingMode } from './learningShotGrouping';

export function LearningShotGrouping(props: {
  video?: LearningReferenceVideo; prompts: Record<string, string>; disabled: boolean;
  onApply: (grouping: ShotGrouping) => void;
  onAutomatic: (signal: AbortSignal, progress: (message: string) => void, maxDuration: GroupDurationLimit) => Promise<AutomaticProposal>;
}) {
  type Draft = { mode: ShotGroupingMode; ranges: GroupRange[]; signature: string; maxDuration: GroupDurationLimit; edited?: boolean; raw?: string; analysis?: AutomaticAnalysis };
  const [draft, setDraft] = useState<Draft>();
  const [status, setStatus] = useState(''), [error, setError] = useState('');
  const [busy, setBusy] = useState(false), [preview, setPreview] = useState<GroupRange>();
  const controller = useRef<AbortController>();
  const signature = shotSourceSignature(props.video);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { controller.current?.abort(); controller.current = undefined; setBusy(false); setDraft(undefined); setPreview(undefined); setError(''); setStatus(''); }, [props.video?.path, signature]);
  const video = props.video;
  const active = activeShotGrouping(video);
  const open = (mode: ShotGroupingMode) => {
    if (!video) return;
    setError(''); setStatus(''); setPreview(undefined);
    try {
      let ranges: GroupRange[] = [];
      if (mode !== 'single') {
        try { ranges = mode === active?.mode ? active.ranges : durationGroupRanges(video); }
        catch (error) { ranges = learningShotRows(video).map(({ start, end }) => ({ start, end })); setError(String(error)); }
      }
      const next: Draft = { mode, ranges, signature, maxDuration: mode === 'duration' && mode === active?.mode ? active.maxDuration ?? 15 : 15, ...(mode === active?.mode ? { raw: active.raw, analysis: active.analysis, edited: active.ranges.some(range => range.reason?.startsWith('手动')) } : {}) };
      setDraft(next);
      if (mode === 'duration' && next.analysis?.method !== 'silero-vad' && ranges.every(range => range.end - range.start <= next.maxDuration + .000004)) void automatic(next);
    } catch (error) { setError(String(error)); }
  };
  const stop = () => { controller.current?.abort(); controller.current = undefined; setBusy(false); setStatus('已停止分析，已应用的分组保留'); };
  const close = () => { stop(); setDraft(undefined); setPreview(undefined); setError(''); };
  const automatic = async (current: Draft) => {
    if (controller.current) return;
    const abort = new AbortController(); controller.current = abort;
    setBusy(true); setError(''); setDraft({ ...current, analysis: undefined });
    try {
      const result = await props.onAutomatic(abort.signal, message => { if (!abort.signal.aborted) setStatus(message); }, current.maxDuration);
      if (!abort.signal.aborted) { setDraft({ ...current, ...result, edited: false }); setStatus('自动合并已完成，请试听并检查分界后应用。'); }
    } catch (error) { if (!abort.signal.aborted) { setError(String(error)); setStatus(''); } }
    finally { if (controller.current === abort) { controller.current = undefined; setBusy(false); } }
  };
  const edit = (ranges: GroupRange[]) => { setDraft(draft ? { ...draft, ranges, edited: true } : undefined); setPreview(undefined); setError(''); };
  let validation = '';
  if (video && draft && draft.mode !== 'single') { try { validateGroupRanges(video, draft.ranges, draft.maxDuration); } catch (error) { validation = String(error); } }
  const rows = video && draft ? draft.mode === 'single' ? learningShotRows(video) : draft.ranges.map((range, index) => ({ ...range, number: String(index + 1).padStart(2, '0'), sources: learningShotRows(video).filter(row => row.start < range.end && row.end > range.start) })) : [];
  return <>
    <div className="learning-group-control">
      <select aria-label="镜号划分" title="选择镜号划分方式，预览后应用" value={active?.mode ?? 'single'} disabled={props.disabled || !video || !learningShotRows(video).length} onChange={event => open(event.target.value as ShotGroupingMode)}>
        <option value="single">逐分镜</option><option value="duration">自动合并</option>
      </select>
      {active && <button type="button" disabled={props.disabled} onClick={() => open(active.mode)} aria-label="调整镜号分组">调整</button>}
    </div>
    {video?.generationGrouping && !active && video.generationGrouping.mode !== 'single' && <span className="learning-group-stale" title="原分镜范围已变化，当前恢复逐分镜，请重新划分">分组待更新</span>}
    {!draft && error && <span role="alert">{error}</span>}
    {draft && video && createPortal(<div className="learning-shot-overlay" role="dialog" aria-modal="true" aria-label="镜号划分预览" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
      <section className="learning-shot-full-text learning-group-dialog">
        <header><div className="learning-group-title"><h3>镜号划分 · {groupingLabels[draft.mode]}</h3><span>{learningShotRows(video).length} 个原分镜 → {rows.length} 个生成镜号</span>{draft.mode === 'duration' && status && <span role="status">{status}</span>}</div>{draft.mode === 'duration' && <div className="learning-group-header-actions"><div className="learning-group-limits" role="group" aria-label="合并时长上限">{([10, 15, 30] as const).map(limit => <button type="button" key={limit} aria-pressed={draft.maxDuration === limit} disabled={busy} onClick={() => { if (limit === draft.maxDuration || (draft.edited && !window.confirm('切换时长上限将重新合并，并覆盖手动调整的分界。继续吗？'))) return; setPreview(undefined); setStatus(''); try { void automatic({ ...draft, maxDuration: limit, ranges: durationGroupRanges(video, limit), edited: false }); } catch (error) { setDraft({ ...draft, maxDuration: limit, ranges: learningShotRows(video).map(({ start, end }) => ({ start, end })), analysis: undefined }); setError(String(error)); } }}>{limit} 秒</button>)}</div><button type="button" disabled={busy || draft.ranges.some(range => range.end - range.start > draft.maxDuration + .000004)} onClick={() => { if (!draft.edited || window.confirm('重新分析将覆盖手动调整的分界。继续吗？')) void automatic(draft); }}>{draft.analysis ? '重新本地分析' : '本地分析'}</button>{busy && <button type="button" onClick={stop}>停止分析</button>}</div>}</header>
        <div className="learning-group-body">
        {draft.mode !== 'duration' && status && <p role="status">{status}</p>}{(error || validation) && <p className="form-error" role="alert">{error || validation}</p>}
        {preview && <div className="learning-group-preview"><LearningClipPlayer key={`${preview.start}:${preview.end}`} path={video.path} start={preview.start} end={preview.end} sourceOffset={0} number={draft.ranges.indexOf(preview) + 1} active autoPlay frameRate={video.frameRate} onActivate={() => {}} onTime={() => {}} /><button type="button" onClick={() => setPreview(undefined)}>关闭试听</button></div>}
        <div className="learning-group-list">{rows.map((row, index) => {
          const range = draft.ranges[index];
          const sources = 'sources' in row ? row.sources : [row];
          return <article key={index}>
            <div><strong>镜号 {row.number} · 时长 {learningVideoDurationTimecode(row.start, row.end, video.frameRate)}</strong><span>原分镜 {sources?.map(source => source.number).join('、')} · 原片 {learningVideoTimecode(row.start, video.frameRate)}–{learningVideoTimecode(row.end, video.frameRate)}</span>{row.end - row.start < 4 && <small>不足 4 秒，可调整相邻分界</small>}{'reason' in row && row.reason && <small>{row.reason}</small>}</div>
            {draft.mode !== 'single' && <div className="learning-group-row-actions">
              <button type="button" disabled={busy} onClick={() => setPreview(range)}>试听</button>
              {index < rows.length - 1 && <label>结束分镜 <select aria-label={`镜号 ${row.number} 结束分镜`} value={range.end} disabled={busy} onChange={event => {
                const end = Number(event.target.value);
                const ranges = draft.ranges.map(item => ({ ...item })); ranges[index].end = end; ranges[index].reason = '手动调整分界'; ranges[index + 1].start = end; edit(ranges);
              }}>{learningShotRows(video).filter(source => source.end > range.start && source.end < draft.ranges[index + 1].end && source.end - range.start <= draft.maxDuration + .000004 && draft.ranges[index + 1].end - source.end <= draft.maxDuration + .000004).map(source => <option key={source.number} value={source.end}>{source.number} · {learningVideoTimecode(source.end, video.frameRate)}</option>)}</select></label>}
              <button type="button" disabled={busy || !learningShotRows(video).some(source => source.end > range.start && source.end < range.end && source.end - range.start <= draft.maxDuration + .000004 && range.end - source.end <= draft.maxDuration + .000004)} onClick={() => {
                const candidates = learningShotRows(video).map(source => source.end).filter(time => time > range.start && time < range.end && time - range.start <= draft.maxDuration + .000004 && range.end - time <= draft.maxDuration + .000004);
                const middle = candidates.sort((a, b) => Math.abs(a - (range.start + range.end) / 2) - Math.abs(b - (range.start + range.end) / 2))[0];
                edit([...draft.ranges.slice(0, index), { start: range.start, end: middle, reason: '手动拆组' }, { start: middle, end: range.end, reason: '手动拆组' }, ...draft.ranges.slice(index + 1)]);
              }}>拆组</button>
              {index < rows.length - 1 && <button type="button" disabled={busy || draft.ranges[index + 1].end - range.start > draft.maxDuration + .000004} onClick={() => edit([...draft.ranges.slice(0, index), { start: range.start, end: draft.ranges[index + 1].end, reason: '手动合并' }, ...draft.ranges.slice(index + 2)])}>合并下一组</button>}
            </div>}
          </article>;
        })}</div>
        </div>
        <footer className="learning-group-footer">
        <div className="modal-actions"><button type="button" autoFocus className="cancel-button" onClick={close}>取消</button><button type="button" className="primary-button" disabled={busy || !!validation || props.disabled || draft.signature !== signature || (draft.mode === 'duration' && !draft.analysis)} onClick={() => {
          try { const grouping = buildShotGrouping(video, draft.mode, draft.ranges, props.prompts, draft.maxDuration); if (draft.raw) grouping.raw = draft.raw; if (draft.analysis) grouping.analysis = draft.analysis; props.onApply(grouping); setDraft(undefined); setPreview(undefined); } catch (error) { setError(String(error)); }
        }}>应用划分</button></div>
        </footer>
      </section>
    </div>, document.body)}
  </>;
}
