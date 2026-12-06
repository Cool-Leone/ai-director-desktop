import React from 'react';
import { createRoot } from 'react-dom/client';
import { useAiRequestLogs } from '../src/useAiRequestLogs';
import { AiRequestLogDialog } from '../src/AiRequestLogDialog';

const fixture = window as any;
const root = createRoot(document.getElementById('root')!);
function Harness() {
  const logs = useAiRequestLogs({ id: 'project-a', name: '测试项目' });
  fixture.logActions = logs;
  return <><span data-error>{logs.storageError}</span><AiRequestLogDialog entries={logs.entries}
    onClose={() => {}} onClear={logs.remove} onStopApi={logs.stop} onDeleteApi={id => logs.remove([id])} /></>;
}
let generation = 0;
fixture.restart = () => root.render(<Harness key={++generation} />);
fixture.restart();
