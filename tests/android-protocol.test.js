const test = require('node:test');
const assert = require('node:assert');
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
global.atob = (s) => Buffer.from(s, 'base64').toString('binary');
const P = require('../android/app/src/main/assets/protocol.js');

test('setup message has model, audio, voice, transcription, no tools', () => {
  const m = P.setupMessage('gemini-2.5-flash-native-audio-latest', 'Kore', 'ar');
  assert.equal(m.setup.model, 'models/gemini-2.5-flash-native-audio-latest');
  assert.deepEqual(m.setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(m.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.ok(m.setup.inputAudioTranscription);
  assert.ok(m.setup.outputAudioTranscription);
  assert.equal(m.setup.tools, undefined);
});

test('audio chunk and text turn shapes', () => {
  assert.equal(P.audioChunkMessage('AA==').realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  const t = P.textTurnMessage('ازيك');
  assert.equal(t.clientContent.turns[0].parts[0].text, 'ازيك');
  assert.equal(t.clientContent.turnComplete, true);
});

test('pcm round trip and clipping', () => {
  const input = new Float32Array([0, 0.5, -0.5, 2, -2]);
  const out = P.pcm16Base64ToFloat32(P.floatToPcm16Base64(input));
  assert.ok(Math.abs(out[1] - 0.5) < 0.001);
  assert.ok(out[3] <= 1 && out[4] >= -1);
});

test('48k downsamples to 16k length', () => {
  const input = new Float32Array(4800).fill(0.25);
  const out = P.downsampleTo16k(input, 48000);
  assert.equal(out.length, 1600);
  assert.ok(Math.abs(out[0] - 0.25) < 0.001);
});

test('live models filter', () => {
  const models = P.liveModelsFrom({ models: [
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-live-2.5-flash-preview', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-2.5-flash-native-audio-latest', supportedGenerationMethods: [] }
  ] });
  assert.deepEqual(models, ['gemini-live-2.5-flash-preview', 'gemini-2.5-flash-native-audio-latest']);
});

test('claude and openai builders/extractors', () => {
  const history = [{ role: 'user', content: 'ازيك' }];
  assert.equal(JSON.parse(P.claudeBody('claude-sonnet-4-5', history)).messages[0].content, 'ازيك');
  assert.equal(P.claudeText({ content: [{ type: 'text', text: 'تمام' }] }), 'تمام');
  assert.equal(JSON.parse(P.openAiBody('m', history)).messages.length, 2);
  assert.equal(P.openAiText({ choices: [{ message: { content: 'أهلاً' } }] }), 'أهلاً');
});

test('0.1.5 mic permission flow and compact UI regressions', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const java = fs.readFileSync(path.join(root,
    'android/app/src/main/java/com/aymankhalil/nonilive/MainActivity.java'), 'utf8');
  const app = fs.readFileSync(path.join(root,
    'android/app/src/main/assets/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(root,
    'android/app/src/main/assets/index.html'), 'utf8');
  const gradle = fs.readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  assert.match(java, /pendingPermissionRequest = request/);
  assert.match(java, /onRequestPermissionsResult/);
  assert.match(java, /showMicExplanation/);
  assert.match(java, /setTextZoom\(100\)/);
  assert.doesNotMatch(java, /requestPermissions\(new String\[\]\{Manifest\.permission\.RECORD_AUDIO\}, REQ_MIC\);\n        \}\n\n        webView\.loadUrl/);
  assert.match(app, /ensureNativeMic\(\)\.then/);
  assert.match(app, /__micPermissionResult/);
  assert.match(app, /secureContext|isSecureContext/);
  assert.match(html, /position:fixed; inset:8px/);
  assert.match(html, /id="closeSettings"/);
  assert.match(html, /width:76px; height:76px/);
  assert.match(gradle, /versionCode 15/);
  assert.match(gradle, /versionName "0\.1\.5"/);
});
