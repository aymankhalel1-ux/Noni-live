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
  assert.deepEqual(models, ['gemini-2.5-flash-native-audio-latest', 'gemini-live-2.5-flash-preview']);
});

test('claude and openai builders/extractors', () => {
  const history = [{ role: 'user', content: 'ازيك' }];
  assert.equal(JSON.parse(P.claudeBody('claude-sonnet-4-5', history)).messages[0].content, 'ازيك');
  assert.equal(P.claudeText({ content: [{ type: 'text', text: 'تمام' }] }), 'تمام');
  assert.equal(JSON.parse(P.openAiBody('m', history)).messages.length, 2);
  assert.equal(P.openAiText({ choices: [{ message: { content: 'أهلاً' } }] }), 'أهلاً');
});

test('mic permission flow and compact UI regressions', () => {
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
  assert.match(gradle, /versionCode 17/);
  assert.match(gradle, /versionName "0\.1\.7"/);
});

test('0.1.6 protocol matches working desktop (diff regression)', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const app = fs.readFileSync(path.join(root,
    'android/app/src/main/assets/app.js'), 'utf8');
  // Same WS endpoint + setup shape as desktop live-protocol.js
  assert.match(P.liveUrl('k e y'),
    /^wss:\/\/generativelanguage\.googleapis\.com\/ws\/google\.ai\.generativelanguage\.v1beta\.GenerativeService\.BidiGenerateContent\?key=k%20e%20y$/);
  const setup = P.setupMessage('models/gemini-2.5-flash-native-audio-latest', 'Aoede', 'ar');
  assert.equal(setup.setup.model, 'models/gemini-2.5-flash-native-audio-latest');
  assert.deepEqual(Object.keys(setup.setup).sort(),
    ['generationConfig', 'inputAudioTranscription', 'model',
     'outputAudioTranscription', 'systemInstruction']);
  // Desktop fallback models are all present, current model included
  for (const m of ['gemini-2.5-flash-native-audio-latest',
    'gemini-3.1-flash-live-preview',
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-2.5-flash-preview-native-audio-dialog', 'gemini-3.8-live'])
    assert.ok(P.LIVE_MODELS.includes(m), m);
  // Models list: pageSize=200 + pagination token (desktop), header auth in app
  assert.equal(P.modelsUrl(''),
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200');
  assert.match(P.modelsUrl('tok/1'), /pageToken=tok%2F1$/);
  assert.match(app, /x-goog-api-key/);
  assert.match(app, /nextPageToken/);
  assert.match(app, /fetchGeminiLiveModels/);
  // Binary frames decoded like desktop
  assert.match(app, /binaryType = 'arraybuffer'/);
  const frame = new TextEncoder().encode(JSON.stringify({ setupComplete: {} }));
  assert.deepEqual(P.parseWsData(frame.buffer), { setupComplete: {} });
  assert.deepEqual(P.parseWsData('{"setupComplete":{}}'), { setupComplete: {} });
  assert.equal(P.parseWsData(null), null);
  // Real close code/reason surfaced in Arabic; onerror must not reject early
  assert.match(P.wsCloseAr(1008, 'model not found'), /1008/);
  assert.match(P.wsCloseAr(1008, 'model not found'), /model not found/);
  assert.doesNotMatch(app, /reject\(new Error\('all models unavailable'\)\)/);
  assert.doesNotMatch(app, /err && err\.name \? micErrorText/);
});

test('live models filter: paginated array, excludes translate/transcribe, sorted', () => {
  const models = P.liveModelsFrom([
    { name: 'models/gemini-3.5-live-translate-preview', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-2.5-flash-native-audio-latest', supportedGenerationMethods: [] },
    { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-3.5-transcribe-live', supportedGenerationMethods: ['bidiGenerateContent'] }
  ]);
  assert.deepEqual(models,
    ['gemini-2.5-flash-native-audio-latest', 'gemini-3.8-live']);
});

test('0.1.7 providers: registry, urls, warnings, whitelist', () => {
  const ids = P.PROVIDERS.map(p => p.id);
  assert.deepEqual(ids, ['gemini','claude','openai','groq','openrouter','deepseek',
    'mistral','cerebras','nvidia','github','qwen']);
  for (const p of P.PROVIDERS) {
    assert.ok(p.name && p.desc && p.keyUrl.startsWith('https://'), p.id);
    assert.ok(P.isAllowedUrl(p.baseUrl), p.id + ' ' + p.baseUrl);
  }
  assert.equal(P.providerById('groq').baseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(P.providerById('openrouter').baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(P.providerById('deepseek').baseUrl, 'https://api.deepseek.com');
  assert.match(P.providerById('deepseek').warn, /مدفوع/);
  assert.match(P.providerById('github').warn, /2026/);
  assert.equal(P.providerById('mistral').baseUrl, 'https://api.mistral.ai/v1');
  assert.equal(P.providerById('cerebras').baseUrl, 'https://api.cerebras.ai/v1');
  assert.equal(P.providerById('nvidia').baseUrl, 'https://integrate.api.nvidia.com/v1');
  assert.equal(P.providerById('qwen').baseUrl,
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1');
  assert.equal(P.chatUrl(P.providerById('groq')),
    'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(P.chatUrl(P.providerById('claude')), 'https://api.anthropic.com/v1/messages');
  assert.equal(P.providerModelsUrl(P.providerById('qwen')),
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models');
  assert.equal(P.isAllowedUrl('http://api.groq.com/openai/v1/models'), false);
  assert.equal(P.isAllowedUrl('https://api.groq.com.evil.example/models'), false);
  assert.equal(P.isAllowedUrl('https://169.254.169.254/latest/meta-data'), false);
});

test('0.1.7 dynamic model lists: openrouter free-only, claude/github shapes', () => {
  assert.deepEqual(P.modelsFromResponse(P.providerById('openrouter'),
    { data: [{ id: 'x/y:free' }, { id: 'x/paid' }, { id: 'openrouter/free' }, { id: 'x/y:free' }] }),
    ['openrouter/free', 'x/y:free']);
  assert.deepEqual(P.modelsFromResponse(P.providerById('claude'),
    { data: [{ id: 'claude-sonnet-4-5' }] }), ['claude-sonnet-4-5']);
  assert.deepEqual(P.modelsFromResponse(P.providerById('github'),
    [{ name: 'openai/gpt-4o-mini' }]), ['openai/gpt-4o-mini']);
  assert.deepEqual(P.modelsFromResponse(P.providerById('groq'), {}), []);
});

test('0.1.7 auto-switch order: next with key only, wraps, kinds filter', () => {
  const has = id => ['claude', 'qwen', 'gemini'].includes(id);
  assert.deepEqual(P.autoSwitchOrder('groq', has, ['claude', 'openai']), ['qwen', 'claude']);
  assert.deepEqual(P.autoSwitchOrder('qwen', has, ['claude', 'openai']), ['claude']);
  assert.deepEqual(P.autoSwitchOrder('claude', () => false, ['claude', 'openai']), []);
  assert.equal(P.isQuotaFailure(429, ''), true);
  assert.equal(P.isQuotaFailure(400, 'insufficient balance'), true);
  assert.equal(P.isQuotaFailure(500, 'oops'), false);
});

test('0.1.7 UI/native regressions: picker, toggle off, accordions, icon, whitelist', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = path.join(__dirname, '..');
  const read = f => fs.readFileSync(path.join(root, f), 'utf8');
  const html = read('android/app/src/main/assets/index.html');
  const app = read('android/app/src/main/assets/app.js');
  const java = read('android/app/src/main/java/com/aymankhalil/nonilive/MainActivity.java');
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  const gradle = read('android/app/build.gradle');
  assert.match(html, /id="modelPickerBtn"/);
  assert.match(html, /id="pickerList"/);
  assert.match(html, /id="autoSwitch"/);
  assert.doesNotMatch(html, /id="autoSwitch"[^>]*checked/);
  assert.match(html, /id="providerSettings"/);
  assert.match(app, /settings\.autoSwitch = false/);
  assert.match(app, /pickerItem/);
  assert.match(app, /'✓'/);
  assert.match(app, /details/);
  assert.match(app, /providerBox/);
  assert.match(app, /testProvider/);
  assert.match(app, /tryTextChain/);
  assert.match(app, /بدّلت تلقائياً/);
  assert.match(app, /speakDevice\(reply\)/);
  // every provider key saved separately through the Keystore bridge
  assert.match(app, /bridge\.saveKey\(prov\.id, v\)/);
  assert.match(java, /ALLOWED_HOSTS/);
  for (const host of P.ALLOWED_HOSTS) assert.ok(java.includes('"' + host + '"'), host);
  assert.match(java, /setInstanceFollowRedirects\(false\)/);
  assert.match(java, /validKeyName/);
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
  assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher_round"/);
  for (const f of ['mipmap-anydpi-v26/ic_launcher.xml',
                   'mipmap-anydpi-v26/ic_launcher_round.xml',
                   'drawable/ic_launcher_foreground.xml',
                   'values/ic_launcher_background.xml'])
    assert.ok(fs.existsSync(path.join(root, 'android/app/src/main/res', f)), f);
  assert.match(gradle, /versionCode 17/);
  assert.match(gradle, /versionName "0\.1\.7"/);
});
