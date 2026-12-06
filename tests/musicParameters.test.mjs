import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeMusicPreferences, resolveMusicLimits } from '../src/musicParameters.ts';

test('all music modes default to automatic duration and score length', () => {
  for (const mode of ['song','cover','instrumental']) {
    const parameters=normalizeMusicPreferences(null,mode);
    assert.equal(parameters.durationMode,'auto');
    assert.equal(parameters.tokensMode,'auto');
    assert.deepEqual(resolveMusicLimits(parameters,mode),{maxDuration:600,maxAbcTokens:20000});
  }
});

test('legacy settings retain their manual values while starting in automatic mode', () => {
  const parameters=normalizeMusicPreferences({duration:180,tokens:4096,seed:42,steps:24},'song');
  assert.equal(parameters.duration,180);
  assert.equal(parameters.tokens,4096);
  assert.deepEqual(resolveMusicLimits(parameters,'song'),{maxDuration:600,maxAbcTokens:20000});
  assert.deepEqual(resolveMusicLimits({...parameters,durationMode:'manual',tokensMode:'manual'},'song'),{maxDuration:180,maxAbcTokens:4096});
});

test('cover automatic duration follows the original recording and stays within service limits', () => {
  const parameters=normalizeMusicPreferences({},'cover');
  assert.equal(resolveMusicLimits(parameters,'cover',147.25).maxDuration,148);
  assert.equal(resolveMusicLimits(parameters,'cover',0.2).maxDuration,1);
  assert.equal(resolveMusicLimits(parameters,'cover',720).maxDuration,600);
  for (const invalid of [undefined,0,-20,Infinity,NaN]) assert.equal(resolveMusicLimits(parameters,'cover',invalid).maxDuration,600);
  assert.equal(resolveMusicLimits(parameters,'song',10).maxDuration,600);
});

test('manual choices persist independently and override source duration', () => {
  const parameters=normalizeMusicPreferences({durationMode:'manual',duration:90,tokensMode:'manual',tokens:10240},'cover');
  assert.deepEqual(resolveMusicLimits(parameters,'cover',147),{maxDuration:90,maxAbcTokens:10240});
  assert.deepEqual(resolveMusicLimits({...parameters,tokensMode:'auto'},'cover',147),{maxDuration:90,maxAbcTokens:20000});
  assert.deepEqual(resolveMusicLimits({...parameters,durationMode:'auto'},'cover',147),{maxDuration:147,maxAbcTokens:10240});
  assert.deepEqual(normalizeMusicPreferences(parameters,'cover'),parameters);
});

test('invalid persisted values fall back to valid defaults', () => {
  const parameters=normalizeMusicPreferences({duration:-1,tokens:Infinity,seed:NaN,steps:101,durationMode:'unknown',tokensMode:false},'song');
  assert.deepEqual(parameters,{duration:120,tokens:8192,seed:-1,steps:32,prompt:'',lyrics:'',audioPath:'',durationMode:'auto',tokensMode:'auto'});
});
