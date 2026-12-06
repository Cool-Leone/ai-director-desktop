import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LearningReferenceVideo } from './LearningVideoEditor';

type Props = {
  video?: LearningReferenceVideo; videoNumber: number; text: string; providerPicker: ReactNode; unsupportedReason: string;
  onChange: (text: string) => void; onFlush: () => void;
  onGenerate: (signal: AbortSignal, progress: (message: string) => void) => Promise<void>;
};

export function LearningVideoScript(props: Props) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const controller = useRef<AbortController>();
  const [speaking, setSpeaking] = useState(false);
  const [paused, setPaused] = useState(false);
  const [rate, setRate] = useState(1);
  const speechActive = useRef(false);
  const speechRate = useRef(rate); speechRate.current = rate;
  const stopSpeech = () => {
    if (speechActive.current) { speechActive.current = false; window.speechSynthesis?.cancel(); }
    setSpeaking(false); setPaused(false);
  };
  useEffect(() => () => {
    controller.current?.abort();
    if (speechActive.current) { speechActive.current = false; window.speechSynthesis?.cancel(); }
  }, []);
  const startSpeech = () => {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') { setError('当前环境不支持语音朗读。'); return; }
    const chunks = props.text.match(/[^。！？；\n]{1,180}[。！？；\n]?/g) ?? [];
    stopSpeech();
    speechActive.current = true; setSpeaking(true);
    const speak = (index: number) => {
      if (!speechActive.current) return;
      if (index >= chunks.length) { speechActive.current = false; setSpeaking(false); setPaused(false); return; }
      const utterance = new SpeechSynthesisUtterance(chunks[index]);
      utterance.lang = 'zh-CN'; utterance.rate = speechRate.current;
      utterance.onend = () => speak(index + 1);
      utterance.onerror = () => { if (speechActive.current) stopSpeech(); };
      window.speechSynthesis.speak(utterance);
    };
    speak(0);
  };
  const generate = async (confirmed = false) => {
    if (controller.current || !props.video || props.unsupportedReason) return;
    if (!confirmed && props.text.trim()) { setConfirmReplace(true); return; }
    setConfirmReplace(false); stopSpeech();
    const abort = new AbortController(); controller.current = abort;
    setBusy(true); setError(''); setStatus('');
    try {
      await props.onGenerate(abort.signal, message => { if (!abort.signal.aborted) setStatus(message); });
      if (!abort.signal.aborted) { props.onFlush(); setStatus('脚本已生成并保存。'); }
    } catch (error) { if (!abort.signal.aborted) { setStatus(''); setError(String(error)); } }
    finally { if (controller.current === abort) { controller.current = undefined; setBusy(false); } }
  };
  const count = props.text.replace(/\s/g, '').length;
  return <section className="chapter-content-panel chapter-body-content-panel learning-script-content" aria-label="参考视频脚本">
    <header className="chapter-content-heading chapter-body-heading">
      <div className="chapter-outline-title-wrap"><h3 title={props.video?.name}>{props.video ? `${String(props.videoNumber).padStart(2, '0')}·${props.video.name}` : '选择一个参考视频'}</h3><span className="chapter-word-count" aria-label={`脚本 ${count} 字`}>· {count.toLocaleString('zh-CN')} 字</span></div>
      <div className="framework-generate-actions">
        {props.text.trim() && <div className="chapter-speech-actions"><button type="button" className="chapter-speech-button" onClick={() => {
          if (!speaking) startSpeech();
          else if (paused) { window.speechSynthesis.resume(); setPaused(false); }
          else { window.speechSynthesis.pause(); setPaused(true); }
        }}>{speaking ? paused ? '▶ 继续' : 'Ⅱ 暂停' : '🔊 朗读'}</button>{speaking && <button type="button" className="chapter-speech-stop" onClick={stopSpeech}>停止朗读</button>}<select aria-label="朗读速度" value={rate} onChange={event => setRate(Number(event.target.value))}><option value={0.75}>慢速</option><option value={1}>正常</option><option value={1.5}>快速</option><option value={2}>极速</option></select></div>}
        {props.providerPicker}
        <button type="button" className="primary-button framework-generate-button" disabled={!props.video || busy || !!props.unsupportedReason} onClick={() => void generate()}>{busy ? '生成中…' : '生成脚本'}</button>
        {busy && <button type="button" className="cancel-button" onClick={() => { controller.current?.abort(); controller.current = undefined; setBusy(false); setStatus('已停止生成，原脚本已保留。'); }}>停止</button>}
      </div>
    </header>
    {props.unsupportedReason && <p className="learning-video-hint">{props.unsupportedReason}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}{status && <p className="learning-video-hint" role="status">{status}</p>}
    <textarea className="chapter-longform-textarea" aria-label="视频脚本编辑器" value={props.text} onChange={event => { stopSpeech(); props.onChange(event.target.value); }} onBlur={props.onFlush} disabled={!props.video} spellCheck={false} placeholder={props.video ? '在这里编写脚本，或点击“生成脚本”根据完整视频生成…' : '请先在左侧导入或选择参考视频'} />
    {confirmReplace && createPortal(<div className="learning-shot-overlay" role="dialog" aria-modal="true" aria-label="重新生成脚本" onKeyDown={event => { if (event.key === 'Escape') setConfirmReplace(false); }}><section className="learning-shot-full-text"><h3>重新生成脚本</h3><p>生成成功后将替换当前视频的脚本，是否继续？</p><div className="modal-actions"><button type="button" autoFocus className="cancel-button" onClick={() => setConfirmReplace(false)}>取消</button><button type="button" className="primary-button" onClick={() => void generate(true)}>继续生成</button></div></section></div>, document.body)}
  </section>;
}
