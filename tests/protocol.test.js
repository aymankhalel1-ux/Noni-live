'use strict';
const test = require('node:test');
const assert = require('node:assert');
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
global.atob = (s) => Buffer.from(s, 'base64').toString('binary');
const P = require('../src/live-protocol.js');

test('setup message: model, audio, voice, arabic instruction, transcriptions', () => {
  const s = P.buildSetup({ model: P.MODELS[0], voice: 'Kore', language: 'ar' }).setup;
  assert.strictEqual(s.model, 'models/' + P.MODELS[0]);
  assert.deepStrictEqual(s.generationConfig.responseModalities, ['AUDIO']);
  assert.strictEqual(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.match(s.systemInstruction.parts[0].text, /نوني/);
  assert.ok(s.inputAudioTranscription && s.outputAudioTranscription);
});

test('audio chunk mime carries 16000 rate', () => {
  const c = P.buildAudioChunk('AAAA').realtimeInput.audio;
  assert.strictEqual(c.mimeType, 'audio/pcm;rate=16000');
  assert.strictEqual(c.data, 'AAAA');
});

test('typed text turn', () => {
  const t = P.buildTextTurn('ازيك يا نوني').clientContent;
  assert.strictEqual(t.turns[0].parts[0].text, 'ازيك يا نوني');
  assert.strictEqual(t.turnComplete, true);
});

test('pcm round trip and clipping', () => {
  const pcm = P.floatToPcm16(new Float32Array([0, 0.5, -0.5, 2, -2]));
  assert.deepStrictEqual([...pcm], [0, 16384, -16384, 32767, -32768]);
  const back = P.pcm16ToFloat(pcm);
  assert.ok(Math.abs(back[1] - 0.5) < 0.001);
});

test('downsample 48k to 16k keeps length and level', () => {
  const input = new Float32Array(4800).fill(0.25);
  const out = P.downsample(input, 48000, 16000);
  assert.strictEqual(out.length, 1600);
  assert.ok(Math.abs(out[0] - 0.25) < 0.001);
});

test('base64 round trip', () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255, 128]);
  assert.deepStrictEqual([...P.base64ToBytes(P.bytesToBase64(bytes))], [...bytes]);
});

test('level: silence vs speech', () => {
  assert.strictEqual(P.levelOf(new Float32Array(100)), 0);
  assert.ok(P.levelOf(new Float32Array(100).fill(0.3)) > 0.5);
});
