import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AiRequestLogDialog } from '../src/AiRequestLogDialog';
import { WebVideoTaskDetails } from '../src/WebVideoTaskDetails';

const fixture = window as any;
function Harness() {
  const [tasks, setTasks] = useState(fixture.tasks);
  const [entries, setEntries] = useState(fixture.entries);
  const [initialTaskId, setInitialTaskId] = useState('pending-task');
  fixture.setTasks = (items: any[]) => { fixture.records = Object.fromEntries(items.map(task => [task.id, task.delivery ?? { status: 'pending', detail: '' }])); setTasks(items); };
  fixture.addTask = (task: any) => { fixture.records[task.id] = task.delivery ?? { status: 'pending', detail: '' }; setTasks((items: any[]) => [task, ...items]); setInitialTaskId(task.id); };
  fixture.addApi = (entry: any) => setEntries((items: any[]) => [entry, ...items]);
  const clearTasks = async (ids: string[]) => {
    if (fixture.deleteError) throw Error('保存失败');
    const kept = tasks.filter((task: any) => ids.includes(task.id) && (task.delivery?.status === 'sending' || ['downloading', 'importing'].includes(task.autoImportStatus)));
    fixture.stopAttempts = ids;
    fixture.clearedTasks = ids.filter(id => !kept.some((task: any) => task.id === id));
    setTasks((items: any[]) => items.filter(item => !fixture.clearedTasks.includes(item.id)));
    if (kept.length) throw Error('停止未确认，保留原记录');
  };
  const sync = async (id: string, delivery: any) => setTasks((items: any[]) => items.map(task => task.id === id ? { ...task, delivery } : task));
  return <AiRequestLogDialog entries={entries} webTasks={tasks} projectName="示例项目" initialTaskId={initialTaskId}
    onStopApi={async id => {
      fixture.apiStopCount = (fixture.apiStopCount ?? 0) + 1;
      await new Promise(resolve => { fixture.releaseStop = resolve; });
      setEntries((items: any[]) => items.map(item => item.id === id ? { ...item, status: 'stopped', finishedAtIso: new Date().toISOString(), durationSeconds: 7 } : item));
    }}
    onStopWebTask={async id => {
      fixture.webStopCount = (fixture.webStopCount ?? 0) + 1;
      await new Promise(resolve => { fixture.releaseStop = resolve; });
      const uncertain = fixture.stopError;
      setTasks((items: any[]) => items.map(item => item.id === id ? { ...item, autoImportStatus: undefined, termination: { status: uncertain ? 'uncertain' : 'stopped', at: new Date().toISOString(), localStopped: true, message: uncertain ? '停止未确认：网页状态待核对' : '任务已终止' } } : item));
      if (uncertain) throw Error('网页状态待核对');
    }}
    onRecoverVideoTask={async entry => { fixture.recoveredEntry = entry; }}
    onDeleteApi={id => { fixture.deletedApi = id; setEntries((items: any[]) => items.filter(item => item.id !== id)); }}
    onDeleteWebTask={async id => { fixture.deletedTask = id; if (fixture.deleteError) throw Error('保存失败'); setTasks((items: any[]) => items.filter(item => item.id !== id)); }}
    onClearWebTasks={clearTasks}
    onClear={ids => { fixture.cleared = true; fixture.apiStopAttempts = ids; const removed=ids.filter(id => !entries.some((entry: any) => entry.id===id&&entry.status==='pending')); setEntries((items: any[]) => items.filter(item => !removed.includes(item.id))); if(removed.length!==ids.length) throw Error('API 停止未确认'); }} onClose={() => { fixture.closed = true; }}
    renderWebTask={(task, onBusyChange) => <WebVideoTaskDetails key={task.id} projectId="project" projectName="示例项目" task={task}
      onSync={sync} onBusyChange={onBusyChange} onSave={async () => { fixture.saved = true; }} onView={() => { fixture.viewed = true; }}
      onResend={async current => {
        fixture.resendCount = (fixture.resendCount ?? 0) + 1;
        fixture.resent = current;
        await new Promise(resolve => { fixture.releaseResend = resolve; });
        if (fixture.resendError) throw Error('原任务参考图缺失，未重新发送');
        const delivery = { ...current.delivery, status: 'sent', generationStatus: 'waiting', manualResendCount: 1 };
        fixture.records[current.id] = delivery; await sync(current.id, delivery);
        fixture.resendCompleted = true;
      }}
      onSend={async (current, checkOnly) => {
        fixture.sent = { id: current.id, checkOnly: Boolean(checkOnly) };
        await new Promise(resolve => { fixture.releaseSend = resolve; });
        const delivery = { status: 'sent', detail: '网页视频已生成', generationStatus: 'complete', referenceResendAttempted: true, confirmationReferenceAttempted: true, failureRetryAttempted: true, startedAt:'2026-10-11T06:12:05Z', sentAt:'2026-10-11T06:12:05Z', completedAt:'2026-10-11T06:17:10Z' };
        fixture.records[current.id] = delivery; await sync(current.id, delivery);
      }}
      onImport={async current => { fixture.imported = current.id; setTasks((items: any[]) => items.map(item => item.id === current.id ? { ...item, resultAssetId: 'video-asset' } : item)); }}
      onAutoImport={async current => { fixture.autoImported = current.id; setTasks((items: any[]) => items.map(item => item.id === current.id ? { ...item, autoImportStatus: 'downloading', autoImportError: undefined } : item)); await new Promise(resolve => { fixture.releaseImport = resolve; }); setTasks((items: any[]) => items.map(item => item.id === current.id ? { ...item, autoImportStatus: undefined, resultAssetId: 'video-auto-asset', importedAt: new Date().toISOString() } : item)); }}
    />} />;
}
createRoot(document.getElementById('root')!).render(<Harness />);
