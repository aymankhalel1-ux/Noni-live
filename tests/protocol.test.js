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

test('mic attempts: exact then ideal then default, no sampleRate constraint', () => {
  const a = P.micAttempts('mic-123');
  assert.strictEqual(a.length, 3);
  assert.deepStrictEqual(a[0].audio.deviceId, { exact: 'mic-123' });
  assert.deepStrictEqual(a[1].audio.deviceId, { ideal: 'mic-123' });
  assert.strictEqual(a[2].audio, true);
  assert.ok(!JSON.stringify(a).includes('sampleRate'));
  assert.strictEqual(P.micAttempts('').length, 2);
});

test('mic error arabic with real reason', () => {
  const e = new Error('denied'); e.name = 'NotAllowedError';
  assert.match(P.micErrorAr(e), /الخصوصية/);
  assert.match(P.micErrorAr(e), /NotAllowedError/);
  const busy = new Error('busy'); busy.name = 'NotReadableError';
  assert.match(P.micErrorAr(busy), /مشغول/);
});

test('claude and openai request builders + text extraction', () => {
  const msgs = [{ role: 'user', content: 'ازيك' }];
  const c = P.buildClaudeRequest({ model: 'claude-sonnet-4-5', language: 'ar', messages: msgs });
  assert.strictEqual(c.model, 'claude-sonnet-4-5');
  assert.match(c.system, /نوني/);
  assert.deepStrictEqual(c.messages, msgs);
  const o = P.buildOpenAIRequest({ model: 'm1', language: 'en', messages: msgs });
  assert.strictEqual(o.messages[0].role, 'system');
  assert.strictEqual(o.messages[1].content, 'ازيك');
  assert.strictEqual(P.extractClaudeText({ content: [{ type: 'text', text: 'أهلاً' }] }), 'أهلاً');
  assert.strictEqual(P.extractOpenAIText({ choices: [{ message: { content: 'hi' } }] }), 'hi');
});

test('live models from dynamic list incl bidi method', () => {
  const live = P.liveModelsFrom([
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-x-live-preview', supportedGenerationMethods: [] },
    { name: 'models/gemini-y', supportedGenerationMethods: ['bidiGenerateContent'] }
  ]);
  assert.deepStrictEqual(live, ['gemini-x-live-preview', 'gemini-y']);
});
