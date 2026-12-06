import { learningVideoTimecode } from "./learningVideoTimecode";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LearningReferenceVideo } from "./LearningVideoEditor";
import { learningShotRows, type LearningShotRow } from "./learningShotRows";
import { LearningClipPlayer } from "./LearningClipPlayer";
import { LearningShotGrouping } from "./ShotGroupingControl";
import type { AutomaticProposal } from "./learningAutomaticGrouping";
import { activeShotGrouping, generationPromptMap, learningGenerationRows, type GroupDurationLimit, type ShotGrouping } from "./learningShotGrouping";

type Props = {
  hidden?: boolean;
  video?: LearningReferenceVideo; videoNumber?: number; prompts: Record<string, string>; providerPicker: ReactNode; canGenerate: boolean;
  onPrepareClips: () => void;
  onChange: (row: LearningShotRow, text: string, expected?: string) => boolean;
  onGenerate: (selectedIds: readonly string[], signal: AbortSignal, progress: (message: string) => void) => Promise<number>; onFlush: () => void;
  groupingDisabled?: boolean;
  onApplyGrouping: (grouping: ShotGrouping) => void;
  onAutomaticGrouping: (signal: AbortSignal, progress: (message: string) => void, maxDuration: GroupDurationLimit) => Promise<AutomaticProposal>;
};
export function LearningShotTable(props: Props) {
  const rows = learningGenerationRows(props.video);
  const originalRows = learningShotRows(props.video);
  const prompts = generationPromptMap(props.video, props.prompts);
  const grouped = Boolean(activeShotGrouping(props.video));
  const [activeClip, setActiveClip] = useState<string>();
  const playbackSignature = JSON.stringify([props.video?.path, rows.map(row => [row.key, row.clip?.path])]);
  useEffect(() => setActiveClip(undefined), [playbackSignature]);
  const [selection, setSelection] = useState<{ signature: string; ids: Set<string> }>();
  const selectionSignature = JSON.stringify([props.video?.path, rows.map(row => row.key)]);
  const selectedIds = selection?.signature === selectionSignature ? selection.ids : new Set(rows.map(row => row.key));
  const allSelected = rows.length > 0 && selectedIds.size === rows.length;
  const selectedRows = rows.filter(row => selectedIds.has(row.key));
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (selectAllRef.current) selectAllRef.current.indeterminate = selectedRows.length > 0 && !allSelected; }, [selectedRows.length, allSelected]);
  useEffect(() => { setSelection(undefined); setConfirmReplace(undefined); }, [selectionSignature]);
  const [busy, setBusy] = useState<string>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [confirmReplace, setConfirmReplace] = useState<LearningShotRow[]>();
  const [editor, setEditor] = useState<{ row: LearningShotRow; original: string; draft: string; conflict: boolean }>();
  useEffect(() => setEditor(undefined), [selectionSignature]);
  const openEditor = (row: LearningShotRow) => {
    const text = prompts[row.key] ?? "";
    setEditor({ row, original: text, draft: text, conflict: false });
  };
  const controller = useRef<AbortController>();
  useEffect(() => () => controller.current?.abort(), []);
  const generate = async (confirmed = false, targetRows = selectedRows) => {
    if (controller.current || !props.canGenerate || !props.video) return;
    if (!targetRows.length) return;
    if (!confirmed && targetRows.some(row => prompts[row.key]?.trim())) { setConfirmReplace(targetRows); return; }
    setConfirmReplace(undefined);
    const abort = new AbortController(); controller.current = abort;
    setError(""); setStatus(""); setBusy("video");
    try {
      const count = await props.onGenerate(targetRows.map(row => row.key), abort.signal, message => { if (!abort.signal.aborted) setStatus(message); });
      if (!abort.signal.aborted) setStatus(`已生成 ${count} 镜提示词`);
    } catch (error) { if (!abort.signal.aborted) { setStatus(""); setError(String(error)); } }
    finally { if (controller.current === abort) { setBusy(undefined); controller.current = undefined; } }
  };
  const toggleSelection = (id: string) => {
    if (busy) return;
    const ids = new Set(selectedIds);
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    setSelection({ signature: selectionSignature, ids });
    setConfirmReplace(undefined);
  };
  const toggleAll = () => {
    if (busy) return;
    setSelection({ signature: selectionSignature, ids: allSelected ? new Set() : new Set(rows.map(row => row.key)) });
    setConfirmReplace(undefined);
  };
  return <section id="learning-storyboard-panel" hidden={props.hidden} className="learning-shot-table-panel" aria-label="当前视频分镜表格">
    <header className="learning-shot-table-toolbar"><div><h3 className="learning-shot-video-title">{props.video ? <><input ref={selectAllRef} type="checkbox" className="learning-shot-select-all" aria-label="全选镜头" title={allSelected ? "取消全选" : "全选"} checked={allSelected} disabled={!!busy || !rows.length} onChange={toggleAll} /><small>{rows.length}镜{grouped ? ` · 原${originalRows.length}镜` : ""} · 已选 {selectedIds.size}/{rows.length}</small></> : <span>选择一个参考视频</span>}</h3></div><div className="learning-shot-table-actions"><LearningShotGrouping video={props.video} prompts={props.prompts} disabled={!!busy || !!props.groupingDisabled} onApply={props.onApplyGrouping} onAutomatic={props.onAutomaticGrouping} />{props.providerPicker}<button type="button" className="primary-button" disabled={!props.canGenerate || !!busy || !props.video || !selectedRows.length} onClick={() => void generate()}>生成提示词</button></div></header>
    {(status || busy) && <div className="learning-shot-table-status-row"><p className="learning-shot-table-status" role="status">{status || "正在准备生成…"}</p>{busy && <button type="button" className="cancel-button" onClick={() => { controller.current?.abort(); controller.current = undefined; setBusy(undefined); setStatus("已停止生成，现有表格已保留"); }}>停止</button>}</div>}{error && <p className="form-error" role="alert">{error}</p>}
    {rows.length ? <div className="learning-shot-table-scroll"><table className="learning-shot-table"><colgroup><col className="learning-shot-number-col" /><col className="learning-shot-image-col" /><col /></colgroup><tbody>{rows.map(row => {
      const clipId = JSON.stringify([props.video!.path, row.key, row.clip?.path]);
      const isSelected = selectedIds.has(row.key);
      return <tr key={clipId} data-shot-number={row.number} data-selected={isSelected} onDoubleClick={event => { if ((event.target as HTMLElement).closest('button,input,textarea,select,summary,a,video,[role="button"]')) return; toggleSelection(row.key); }}>
        <td><label className="learning-shot-selection"><input type="checkbox" aria-label={`选择镜头 ${row.number}`} checked={isSelected} disabled={!!busy} onClick={event => event.stopPropagation()} onChange={() => toggleSelection(row.key)} /><strong className="learning-shot-number">{row.number}</strong></label><small className="learning-shot-range"><span>{learningVideoTimecode(row.start, props.video?.frameRate)}</span><span>–{learningVideoTimecode(row.end, props.video?.frameRate)}</span></small></td>
        <td><div className="learning-shot-table-clip"><LearningClipPlayer compact
          path={row.clip?.path ?? props.video!.path} start={row.clip ? 0 : row.start} end={row.clip ? row.end - row.start : row.end}
          sourceOffset={row.clip ? row.start : 0} number={Number(row.number)} frameRate={props.video?.frameRate}
          active={activeClip === clipId} onActivate={() => setActiveClip(clipId)} onTime={() => {}} />
        </div>{!row.clip && !grouped && <small className="learning-shot-range">待生成 · 原视频片段预览</small>}</td>
        <td><div className="learning-shot-prompt-field"><button type="button" className="learning-shot-prompt-expand" title="展开编辑" aria-label={`展开镜头 ${row.number} 分镜提示词`} onClick={() => openEditor(row)}>⤢</button><textarea onDoubleClick={event => { event.stopPropagation(); openEditor(row); }} aria-label={`镜头 ${row.number} 分镜提示词`} value={prompts[row.key] ?? ""} placeholder="描述景别、视角、运镜、画面、人物动作及声音…" onChange={event => props.onChange(row, event.target.value)} onBlur={props.onFlush} spellCheck={false} /></div></td>
      </tr>;
    })}</tbody></table></div> : <div className="learning-shot-table-empty"><strong>{props.video ? "当前视频还没有分镜片段" : "请先选择参考视频"}</strong><span>{props.video ? "到“主题”生成全部片段后，这里会自动列出分镜。" : "在左侧导入或选择视频后，查看此视频的分镜片段。"}</span>{props.video && <button type="button" className="cancel-button" onClick={props.onPrepareClips}>前往主题生成片段</button>}</div>}
    {editor && createPortal(<div className="learning-shot-overlay" role="dialog" aria-modal="true" aria-labelledby="learning-shot-editor-title" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setEditor(undefined); } }}><section className="learning-shot-full-text learning-shot-prompt-dialog"><h3 id="learning-shot-editor-title">镜头 {editor.row.number} 分镜提示词</h3><textarea autoFocus aria-label="编辑分镜提示词" value={editor.draft} onChange={event => setEditor({ ...editor, draft: event.target.value })} spellCheck={false} />{editor.conflict && <p className="form-error" role="alert">内容已发生变化，未保存。请复制草稿后关闭窗口，重新打开查看最新内容。</p>}<div className="modal-actions"><button type="button" className="cancel-button" onClick={() => setEditor(undefined)}>取消</button><button type="button" className="primary-button" onClick={() => { if (props.onChange(editor.row, editor.draft, editor.original)) { props.onFlush(); setEditor(undefined); } else setEditor({ ...editor, conflict: true }); }}>保存</button></div></section></div>, document.body)}
    {confirmReplace && createPortal(<div className="learning-shot-overlay" role="dialog" aria-modal="true" aria-label="覆盖已选提示词" onKeyDown={event => { if (event.key === "Escape") setConfirmReplace(undefined); }}><section className="learning-shot-full-text"><h3>覆盖已选提示词</h3><p>将为选中的镜头 {confirmReplace.filter(row => prompts[row.key]?.trim()).map(row => row.number).join("、")} 重新生成提示词，并覆盖这些镜头已有的编辑内容。其他镜头不会改变。</p><div className="modal-actions"><button type="button" autoFocus className="cancel-button" onClick={() => setConfirmReplace(undefined)}>取消</button><button type="button" className="primary-button" onClick={() => void generate(true, confirmReplace)}>继续生成</button></div></section></div>, document.body)}
  </section>;
}
