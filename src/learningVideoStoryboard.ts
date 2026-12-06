import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { Nodes } from 'mdast';
import type { LearningReferenceVideo } from './LearningVideoEditor';
import type { LearningAnalysisService } from './learningVideoAnalysis';
import { directVideoUnsupportedReason } from './learningVideoAnalysis.ts';
import type { LearningShotRow } from './learningShotRows.ts';
import { activeShotGrouping, learningGenerationRows } from './learningShotGrouping.ts';

export type VideoStoryboardRow = { number: number; time: number; prompt: string };
export function parseStoryboardTime(value: string): number {
  const match = value.trim().replace(/：/g, ':').match(/^(\d+):([0-5]\d):(\d{2})$/);
  if (!match || Number(match[3]) >= 24) throw Error(`无效的分镜截图时间：${value}，应为分:秒:帧（24fps）。`);
  return Number(match[1]) * 60 + Number(match[2]) + Number(match[3]) / 24;
}
function nodeText(node: Nodes): string {
  if ('value' in node) return node.value;
  if (node.type === 'break') return '\n';
  return 'children' in node ? node.children.map(nodeText).join('') : '';
}
export function parseVideoStoryboard(text: string): VideoStoryboardRow[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(text.trim().replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, ''));
  const table = tree.children.find(node => node.type === 'table' && nodeText(node.children[0]).includes('镜号'));
  if (!table || table.type !== 'table') throw Error('AI 未返回可识别的分镜表格，现有内容已保留。');
  const header = table.children[0].children.map(nodeText);
  const numberIndex = header.findIndex(v=>v.includes('镜号'));
  const timeIndex = header.findIndex(v=>/截图|时间/.test(v));
  const promptIndex = header.findIndex(v=>/提示词/.test(v));
  if (numberIndex < 0 || timeIndex < 0 || promptIndex < 0) throw Error('分镜表格缺少镜号、截图时间或分镜提示词。');
  const rows = table.children.slice(1).map(row => {
    const cells = row.children.map(nodeText);
    const numberText = cells[numberIndex]?.trim();
    const numberMatch = numberText?.match(/^(?:镜头\s*)?(\d+)$/);
    const prompt = cells[promptIndex]?.replace(/<br\s*\/?\s*>/gi, '\n').trim();
    if (!numberMatch || !prompt) throw Error('分镜表格存在无效镜号或空提示词，现有内容已保留。');
    return { number:Number(numberMatch[1]), time:parseStoryboardTime(cells[timeIndex] ?? ''), prompt };
  });
  if (!rows.length || rows.length > 240) throw Error('分镜表格需包含 1–240 镜。');
  if (rows.some(r=>r.number<1) || new Set(rows.map(r=>r.number)).size!==rows.length) throw Error('分镜表格镜号重复或无效。');
  rows.sort((a,b)=>a.time-b.time || a.number-b.number);
  if (rows.some((r,i)=>i>0 && r.time===rows[i-1].time)) throw Error('分镜截图时间重复，请重新生成。');
  return rows.map((r,i)=>({...r,number:i+1}));
}

export type GeneratedLearningShot = { id: string; prompt: string };
export type GeneratedLearningStoryboard = { raw: string; rows: GeneratedLearningShot[]; reference: LearningReferenceVideo };
// Each request contains exactly one video clip. Its destination is known locally;
// the model does not need to reproduce a time-derived identifier or JSON envelope.
export function parseLearningShotPrompt(raw: string, id: string): GeneratedLearningShot[] {
  const prompt = raw.trim();
  if (!prompt) throw Error('AI 返回空分镜提示词，现有内容已保留。');
  return [{ id, prompt }];
}

export async function generateVideoStoryboard(options: {
  reference:LearningReferenceVideo; service:LearningAnalysisService; task:string;
  signal:AbortSignal; progress:(message:string)=>void;
  invoke:<T>(command:string,args:Record<string,unknown>)=>Promise<T>;
  request:(source:string,command:string,input:Record<string,unknown>,validate?:(raw:string)=>void|Promise<void>)=>Promise<string>;
  renderGroups?:(ranges:LearningShotRow[])=>Promise<{start:number;end:number;path:string}[]>;
  apply?:(result:GeneratedLearningStoryboard)=>Promise<void>;
  selectedIds?: readonly string[];
}) {
  const {service,signal,progress,invoke,request,reference}=options;
  const check=()=>{if(signal.aborted) throw Error('已停止生成。');};
  check();
  const reason=directVideoUnsupportedReason(service);
  if(reason) throw Error(reason);
  const config={baseUrl:service.baseUrl,apiKey:service.apiKey,model:service.model};
  const allRanges = learningGenerationRows(reference);
  if (!allRanges.length) throw Error('当前没有分镜范围，请先到“主题”设置分镜。');
  const selected = options.selectedIds === undefined ? undefined : new Set(options.selectedIds);
  if (selected && (!selected.size || selected.size !== options.selectedIds!.length || [...selected].some(id => !allRanges.some(row => row.key === id)))) throw Error('选中的镜头无效，请重新选择。');
  const ranges = selected ? allRanges.filter(row => selected.has(row.key)) : allRanges;
  if (ranges.length > 240 || new Set(ranges.map(row => row.key)).size !== ranges.length || ranges.some(row => !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.start < 0 || row.end <= row.start)) throw Error('分镜范围无效，请先到“主题”检查分镜。');
  {
    const grouped = Boolean(activeShotGrouping(reference));
    let clips: {start:number;end:number;path:string}[] = [];
    if (grouped) {
      if (!options.renderGroups) throw Error('无法生成合并分组的视频片段。');
      progress('正在按分组范围生成参考视频片段…');
      clips = await options.renderGroups(ranges);
      check();
      if (clips.length !== ranges.length || clips.some((clip, i) => !clip.path || clip.path === reference.path || Math.abs(clip.start - ranges[i].start) > .000004 || Math.abs(clip.end - ranges[i].end) > .000004)) throw Error('合并分组视频片段无效，现有提示词已保留。');
    }
    const missing = grouped ? [] : ranges.filter(row => !row.clip?.path || row.clip.path === reference.path);
    if (missing.length) throw Error(`镜头 ${missing.map(row => row.number).join('、')} 尚无独立视频片段，请先到“主题”生成片段。`);
    const rows: GeneratedLearningShot[] = [];
    for (let offset = 0; offset < ranges.length; offset += 20) {
      for (const row of ranges.slice(offset, offset + 20)) {
        check();
        progress(`正在上传第 ${row.number} 镜片段（第 ${Math.floor(offset / 20) + 1}/${Math.ceil(ranges.length / 20)} 批）…`);
        const uploaded = await invoke<{fileId:string;url?:string}>('upload_ai_file', {input:{config,path:grouped ? clips[rows.length].path : row.clip!.path,compressLearningVideo:true}});
        check();
        if (!uploaded.url && !uploaded.fileId) throw Error(`镜头 ${row.number} 视频上传未返回文件链接或 ID。`);
        const video = uploaded.url ? {type:'video_url',video_url:{url:uploaded.url}} : {type:'file',file:{file_id:uploaded.fileId,filename:`shot-${row.number}.mp4`}};
        const prompt = `${options.task}\n\n附件仅为当前${grouped ? '自动合并片段' : '逐分镜片段'}，请只描述该片段的内容，保持画面、动作和声音的连贯性。直接返回提示词正文，不要输出 JSON 或额外说明。`;
        progress(`正在生成第 ${row.number} 镜提示词（${rows.length + 1}/${ranges.length}）…`);
        let parsed: GeneratedLearningShot[] | undefined;
        const raw = await request(`参考视频${grouped ? '自动合并' : '逐分镜'} ${row.number} 提示词生成`, 'chat_with_model', {config,messages:[{role:'user',content:[{type:'text',text:prompt},video]}]}, value => { check(); parsed = parseLearningShotPrompt(value, row.key); });
        check();
        const completed = parsed ?? parseLearningShotPrompt(raw, row.key);
        await options.apply?.({raw, rows:completed, reference});
        rows.push(...completed);
      }
    }
    check();
    const result = {raw:JSON.stringify({shots:rows}),rows,reference};
    return result;
  }
}
