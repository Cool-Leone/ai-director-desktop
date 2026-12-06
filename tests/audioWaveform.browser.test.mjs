import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const port = process.env.AIDY_TEST_CDP_PORT;
function wav(amplitude) {
  const rate = 8000;
  const bytes = Buffer.alloc(44 + rate * 2);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(rate * 2, 40);
  for (let i = 0; i < rate; i++) bytes.writeInt16LE(Math.round(amplitude * 32767 * Math.sin(2 * Math.PI * 200 * i / rate)), 44 + i * 2);
  return `data:audio/wav;base64,${bytes.toString('base64')}`;
}

test('decoded files share a scale and canvas redraws after volume, keyframes and fade changes', { skip: !port }, async () => {
  const bundle = await build({ entryPoints: ['tests/audioWaveform.fixture.tsx'], bundle: true, write: false, format: 'iife', jsx: 'automatic' });
  const tab = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const pending = new Map(); let id = 0;
  socket.onmessage = event => { const response = JSON.parse(event.data); pending.get(response.id)?.(response); pending.delete(response.id); };
  async function call(method, params = {}) {
    const current = ++id; const result = new Promise(resolve => pending.set(current, resolve));
    socket.send(JSON.stringify({ id: current, method, params }));
    const response = await result; if (response.error) throw Error(JSON.stringify(response.error)); return response.result;
  }
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception.description); return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 30)); }
    throw Error(`Missing state: ${expression}`);
  }
  const bars = () => evaluate(`document.querySelector('#loud canvas').bars`);
  try {
    await evaluate(`document.body.innerHTML='<div id="root"></div>';window.sources=${JSON.stringify({ quiet: wav(.1), loud: wav(.8) })};
      const originalFill=CanvasRenderingContext2D.prototype.fillRect;
      CanvasRenderingContext2D.prototype.fillRect=function(x,y,w,h){if(y===10&&h===1){this.canvas.bars=[];this.canvas.draws=(this.canvas.draws??0)+1;}else{(this.canvas.bars??=[]).push({x,height:h,color:this.fillStyle});}return originalFill.call(this,x,y,w,h);};
      window.fetchCount=0;const originalFetch=fetch;window.fetch=(...args)=>{fetchCount++;return originalFetch(...args);};`);
    await evaluate(bundle.outputFiles[0].text);
    await until(`document.querySelector('#loud canvas')?.bars?.length===100&&document.querySelector('#quiet canvas')?.bars?.length===100`);
    const initial = await bars();
    const ratio = await evaluate(`document.querySelector('#loud canvas').bars[20].height/document.querySelector('#quiet canvas').bars[20].height`);
    assert.ok(Math.abs(ratio - 8) < .01, String(ratio));
    await evaluate(`setWaveformOptions({parameters:{volumeDb:-6,fadeIn:0,fadeOut:0}})`);
    await until(`document.querySelector('#loud canvas').bars[20].height<4`);
    assert.ok(Math.abs((await bars())[20].height / initial[20].height - 10 ** (-6 / 20)) < .001);
    await evaluate(`setWaveformOptions({parameters:{volumeDb:0,fadeIn:.5,fadeOut:.5}})`);
    await until(`document.querySelector('#loud canvas').bars[0].height<.2`);
    const faded = await bars();
    assert.ok(faded[0].height < faded[25].height && faded[25].height < faded[49].height);
    assert.ok(faded[99].height < faded[75].height);
    await evaluate(`setWaveformOptions({keyframes:[{time:0,volumeDb:-12},{time:.8,volumeDb:0}]})`);
    await until(`document.querySelector('#loud canvas').bars[0].height>1`);
    const animated = await bars();
    assert.ok(animated[0].height < animated[40].height && animated[40].height < animated[80].height);
    await evaluate(`setWaveformOptions({parameters:{volumeDb:6,fadeIn:0,fadeOut:0}})`);
    await until(`document.querySelector('#loud canvas').bars[0].color==='#f2b35e'`);
    assert.equal((await bars())[0].height, 9);
    assert.equal(await evaluate('fetchCount'), 2);

    // Validate the playback gain uses the same multiplier and reconnecting a
    // reused media element does not try to create a second source node.
    await evaluate(`window.capturedGains=[];const createGain=AudioContext.prototype.createGain;AudioContext.prototype.createGain=function(){const gain=createGain.call(this);capturedGains.push(gain);return gain;};window.audio=document.createElement('audio');audio.crossOrigin='anonymous';audio.src=sources.loud;document.body.append(audio);setEditAudioGain(audio,10**(6/20),true);`);
    const playback = await evaluate(`({volume:audio.volume,gain:capturedGains[0].gain.value})`);
    assert.equal(playback.volume, 1);
    assert.ok(Math.abs(playback.gain - 10 ** (6 / 20)) < .0001);
    await evaluate(`releaseEditAudioGain(audio);setEditAudioGain(audio,.25,true)`);
    assert.equal(await evaluate(`capturedGains.length`), 1);
    assert.equal(await evaluate(`capturedGains[0].gain.value`), .25);
    await evaluate(`releaseEditAudioGain(audio)`);
  } finally { socket.close(); await fetch(`http://127.0.0.1:${port}/json/close/${tab.id}`); }
});
