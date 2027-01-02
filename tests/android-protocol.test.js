const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
global.atob = (s) => Buffer.from(s, 'base64').toString('binary');
const P = require('../android/app/src/main/assets/protocol.js');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const app = read('android/app/src/main/assets/app.js');
const html = read('android/app/src/main/assets/index.html');
const java = read('android/app/src/main/java/com/aymankhalil/nonilive/MainActivity.java');
const gradle = read('android/app/build.gradle');

test('setup message has model, audio, voice, transcription, no tools', () => {
  const m = P.setupMessage('gemini-2.5-flash-native-audio-latest', 'Kore', 'ar');
  assert.equal(m.setup.model, 'models/gemini-2.5-flash-native-audio-latest');
  assert.deepEqual(m.setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(m.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');
  assert.ok(m.setup.inputAudioTranscription);
  assert.ok(m.setup.outputAudioTranscription);
  assert.equal(m.setup.tools, undefined);
  assert.deepEqual(Object.keys(m.setup).sort(),
    ['contextWindowCompression','generationConfig','inputAudioTranscription','model','outputAudioTranscription','sessionResumption','systemInstruction']);
  assert.match(P.setupMessage('m', 'Aoede', 'en').setup.systemInstruction.parts[0].text, /English/);
});

test('audio chunk and text turn shapes; live url', () => {
  assert.equal(P.audioChunkMessage('AA==').realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  const t = P.textTurnMessage('ازيك');
  assert.equal(t.clientContent.turns[0].parts[0].text, 'ازيك');
  assert.equal(t.clientContent.turnComplete, true);
  assert.match(P.liveUrl('k e y'),
    /^wss:\/\/generativelanguage\.googleapis\.com\/ws\/google\.ai\.generativelanguage\.v1beta\.GenerativeService\.BidiGenerateContent\?key=k%20e%20y$/);
  assert.equal(P.modelsUrl(''),
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200');
  assert.match(P.modelsUrl('tok/1'), /pageToken=tok%2F1$/);
});

test('pcm round trip, clipping, downsample, binary frames, close reasons', () => {
  const input = new Float32Array([0, 0.5, -0.5, 2, -2]);
  const out = P.pcm16Base64ToFloat32(P.floatToPcm16Base64(input));
  assert.ok(Math.abs(out[1] - 0.5) < 0.001);
  assert.ok(out[3] <= 1 && out[4] >= -1);
  const down = P.downsampleTo16k(new Float32Array(4800).fill(0.25), 48000);
  assert.equal(down.length, 1600);
  const frame = new TextEncoder().encode(JSON.stringify({ setupComplete: {} }));
  assert.deepEqual(P.parseWsData(frame.buffer), { setupComplete: {} });
  assert.equal(P.parseWsData(null), null);
  assert.match(P.wsCloseAr(1008, 'model not found'), /1008/);
  assert.match(P.wsCloseAr(1008, 'model not found'), /model not found/);
});

test('32ms audio batching: 375 quanta/s become ~31 chunks/s, flush on stop', () => {
  assert.equal(P.LIVE_CHUNK_MS, 32);
  assert.equal(P.batchSizeFor(48000, P.LIVE_CHUNK_MS), 1536);
  const chunks = [];
  const b = P.createPcmBatcher({ inputRate: 48000, batchMs: P.LIVE_CHUNK_MS, onChunk: (c) => chunks.push(c) });
  // One second of worklet quanta (128 samples each = 375 messages).
  for (let i = 0; i < 375; i++) b.push(new Float32Array(128).fill(0.1));
  assert.equal(chunks.length, 31); // 48000 samples / 1536 per 32ms chunk
  // Each chunk is 32ms of 16k PCM16 = 512 samples = 1024 bytes.
  assert.equal(Buffer.from(chunks[0], 'base64').length, 1024);
  assert.equal(b.pending(), 384); // remainder held for next chunk
  // Partial remainder is held until flush (stop), then emitted once.
  b.push(new Float32Array(128).fill(0.1));
  assert.equal(chunks.length, 31);
  b.flush();
  assert.equal(chunks.length, 32);
  b.flush();
  assert.equal(chunks.length, 32);
  assert.match(app, /createPcmBatcher/);
  assert.match(app, /micBatcher\.flush\(\)/);
});

test('dictation wav wrapper + transcription body', () => {
  const chunk = P.floatToPcm16Base64(new Float32Array(1600).fill(0.2));
  const wav = Buffer.from(P.pcmChunksToWavBase64([chunk, chunk], 16000), 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.length, 44 + 6400);
  const body = JSON.parse(P.transcriptionBody('audio/wav', 'QUJD', 'ar'));
  assert.equal(body.contents[0].parts[0].inlineData.mimeType, 'audio/wav');
  assert.match(body.contents[0].parts[1].text, /فرّغ/);
  assert.match(JSON.parse(P.transcriptionBody('audio/wav', 'QUJD', 'en'))
    .contents[0].parts[1].text, /Transcribe/);
});

test('live + typed gemini model filters', () => {
  const list = [
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-live-translate-preview', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-3.8-live', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-2.5-flash-native-audio-latest', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] }
  ];
  assert.deepEqual(P.liveModelsFrom(list),
    ['gemini-3.8-live', 'gemini-2.5-flash-native-audio-latest']);
  assert.deepEqual(P.geminiTypedModelsFrom(list), ['gemini-2.5-flash']);
  for (const m of ['gemini-2.5-flash-native-audio-latest', 'gemini-3.1-flash-live-preview',
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-2.5-flash-preview-native-audio-dialog', 'gemini-3.8-live'])
    assert.ok(P.LIVE_MODELS.includes(m), m);
});

test('final provider list: pruned, honest labels, fallback, fixed endpoints', () => {
  assert.deepEqual(P.PROVIDERS.map((p) => p.id),
    ['gemini', 'groq', 'openrouter', 'mistral', 'cerebras', 'nvidia', 'qwen']);
  for (const removed of ['claude', 'openai', 'deepseek', 'github']) {
    assert.equal(P.isKnownProvider(removed), false, removed);
    assert.equal(P.resolveProviderId(removed), 'gemini', removed);
    assert.ok(!app.includes("'" + removed + "'") || app.includes('REMOVED'),
      removed + ' must not be wired in app.js');
  }
  assert.equal(P.resolveProviderId('groq'), 'groq');
  assert.equal(P.resolveProviderId(undefined), 'gemini');
  assert.equal(P.resolveProviderId('nonsense'), 'gemini');
  for (const p of P.PROVIDERS) {
    assert.ok(p.name && p.desc && p.keyUrl.startsWith('https://'), p.id);
    assert.ok(P.isAllowedUrl(p.baseUrl), p.id);
    assert.ok(P.isAllowedKeyUrl(p.keyUrl), p.id + ' key url');
    assert.equal(p.modeLabel, p.id === 'gemini' ? '🎙 صوت فوري' : '✍ كتابة + صوت الجهاز', p.id);
    assert.equal(P.modeLabelOf(p.id), p.modeLabel);
  }
  assert.equal(P.chatUrl(P.providerById('groq')),
    'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(P.chatUrl(P.providerById('gemini'), 'gemini-2.5-flash'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(P.providerModelsUrl(P.providerById('qwen')),
    'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models');
  assert.equal(P.isAllowedUrl('http://api.groq.com/openai/v1/models'), false);
  assert.equal(P.isAllowedUrl('https://api.groq.com.evil.example/models'), false);
  assert.equal(P.isAllowedUrl('https://api.anthropic.com/v1/messages'), false);
  assert.equal(P.isAllowedUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(P.isAllowedKeyUrl('https://evil.example/keys'), false);
  // No editable baseUrl field anymore (whitelist rejects custom domains).
  assert.doesNotMatch(app, /base-' \+ prov\.id|'base-'/);
  assert.doesNotMatch(app, /settings\.bases\[/);
  assert.match(app, /عنوان الخدمة ثابت/);
});

test('per-provider status labels: no key / untested / ok / fail with reason', () => {
  assert.equal(P.providerStatusLabel(null, false), 'مفيش مفتاح');
  assert.equal(P.providerStatusLabel({ state: 'ok', detail: 'x' }, false), 'مفيش مفتاح');
  assert.equal(P.providerStatusLabel(null, true), 'لم يُختبر');
  assert.match(P.providerStatusLabel({ state: 'ok', detail: '5 موديل' }, true), /^✅ شغال — 5 موديل$/);
  assert.match(P.providerStatusLabel({ state: 'fail', detail: 'المفتاح مرفوض' }, true),
    /^❌ المفتاح مرفوض$/);
  assert.match(app, /settings\.status/);
  assert.match(app, /setStatusOf\(id, 'fail'/);
  assert.match(app, /setStatusOf\(id, 'ok'/);
});

test('exact provider errors: JSON parsed, Arabic class + exact message, empty reply', () => {
  const auth = P.formatProviderError('Groq', 401,
    JSON.stringify({ error: { message: 'Invalid API Key', code: 'invalid_api_key' } }));
  assert.match(auth, /المفتاح مرفوض/);
  assert.match(auth, /Invalid API Key/);
  assert.match(auth, /HTTP 401/);
  const quota = P.formatProviderError('Gemini', 429,
    JSON.stringify({ error: { message: 'Quota exceeded for metric', status: 'RESOURCE_EXHAUSTED' } }));
  assert.match(quota, /الحد المجاني/);
  assert.match(quota, /Quota exceeded/);
  const model = P.formatProviderError('Mistral', 404,
    JSON.stringify({ message: 'model not found: xyz' }));
  assert.match(model, /الموديل ده مش موجود/);
  assert.match(model, /model not found: xyz/);
  const plain = P.formatProviderError('NVIDIA', 500, 'upstream exploded');
  assert.match(plain, /خطأ عند الخدمة/);
  assert.match(plain, /upstream exploded/);
  assert.equal(P.providerErrorMessage('{"error":"bad things"}'), 'bad things');
  assert.ok(P.providerErrorMessage('x'.repeat(1000)).length <= 300);
  assert.match(P.emptyReplyError('Groq'), /رد فاضي/);
  assert.doesNotMatch(app, /'HTTP ' \+ res\.status\)/);
  assert.match(app, /formatProviderError/);
  assert.match(app, /emptyReplyError/);
});

test('typed bodies: language follows setting, history placeholders, extractors', () => {
  const history = [{ role: 'user', content: 'hello' }];
  const en = JSON.parse(P.openAiBody('m', history, { language: 'en' }));
  assert.match(en.messages[0].content, /English/);
  const ar = JSON.parse(P.openAiBody('m', history, { language: 'ar' }));
  assert.match(ar.messages[0].content, /العربي/);
  assert.equal(P.openAiText({ choices: [{ message: { content: 'أهلاً' } }] }), 'أهلاً');
  assert.equal(P.openAiText({ choices: [{ message: { content: [{ type: 'text', text: 'hi' }] } }] }), 'hi');
  assert.equal(P.openAiText({ choices: [] }), '');
  const g = JSON.parse(P.geminiBody(
    [{ role: 'assistant', content: 'تمام' }, { role: 'user', content: 'ازيك' }],
    { language: 'en' }));
  assert.equal(g.contents[0].role, 'model');
  assert.match(g.systemInstruction.parts[0].text, /English/);
  assert.equal(P.geminiText({ candidates: [{ content: { parts: [{ text: 'رد' }] } }] }), 'رد');
  assert.equal(P.geminiText({ candidates: [] }), '');
  assert.doesNotMatch(app, /يا أيمن/);
});

test('attachments: validation limits and kinds', () => {
  assert.deepEqual(P.validateAttachment({ name: 'a.png', type: 'image/png', size: 100 }),
    { ok: true, kind: 'image' });
  assert.equal(P.validateAttachment({ name: 'a.png', type: 'image/png', size: 5 * 1024 * 1024 }).ok, false);
  assert.match(P.validateAttachment({ name: 'a.png', type: 'image/png', size: 5 * 1024 * 1024 }).error, /4MB/);
  assert.equal(P.validateAttachment({ name: 'v.mp4', type: 'video/mp4', size: 15 * 1024 * 1024 }).kind, 'video');
  assert.equal(P.validateAttachment({ name: 'v.mp4', type: 'video/mp4', size: 16 * 1024 * 1024 }).ok, false);
  assert.equal(P.validateAttachment({ name: 'n.txt', type: 'text/plain', size: 201 * 1024 }).ok, false);
  assert.equal(P.validateAttachment({ name: 'n.md', type: '', size: 10 }).kind, 'text');
  assert.equal(P.validateAttachment({ name: 'd.pdf', type: 'application/pdf', size: 10 }).kind, 'pdf');
  assert.equal(P.validateAttachment({ name: 's.mp3', type: 'audio/mpeg', size: 10 }).kind, 'audio');
  assert.equal(P.validateAttachment({ name: 'x.exe', type: 'application/octet-stream', size: 10 }).ok, false);
});

test('attachments: vision gate matrix and payloads', () => {
  assert.equal(P.supportsVision('gemini', 'gemini-2.5-flash'), true);
  assert.equal(P.supportsVision('groq', 'meta-llama/llama-4-scout-17b-16e-instruct'), true);
  assert.equal(P.supportsVision('groq', 'openai/gpt-oss-120b'), false);
  assert.equal(P.supportsVision('openrouter', 'qwen/qwen2.5-vl-72b-instruct:free'), true);
  assert.equal(P.supportsVision('openrouter', 'deepseek/deepseek-chat:free'), false);
  assert.equal(P.supportsVision('mistral', 'pixtral-12b-2409'), true);
  assert.equal(P.supportsVision('mistral', 'mistral-small-latest'), false);
  assert.equal(P.supportsVision('qwen', 'qwen2.5-vl-72b-instruct'), true);
  assert.equal(P.supportsVision('qwen', 'qwen-plus'), false);
  assert.equal(P.supportsVision('nvidia', 'meta/llama-3.2-90b-vision-instruct'), true);
  assert.equal(P.supportsVision('cerebras', 'llama-3.3-70b'), false);
  // pdf/video are Gemini-only with a clear Arabic reason.
  assert.equal(P.supportsAttachment('gemini', 'gemini-2.5-flash', 'pdf').ok, true);
  assert.match(P.supportsAttachment('groq', 'x', 'pdf').reason, /Gemini بس/);
  assert.equal(P.supportsAttachment('gemini', 'gemini-2.5-flash', 'video').ok, true);
  assert.match(P.supportsAttachment('mistral', 'pixtral-12b', 'video').reason, /الفيديو/);
  assert.equal(P.supportsAttachment('cerebras', 'llama-3.3-70b', 'text').ok, true);
  assert.match(P.supportsAttachment('cerebras', 'llama-3.3-70b', 'image').reason, /مش بيشوف صور/);

  const history = [{ role: 'user', content: 'صف الصورة دي [صورة مرفقة: a.png]' }];
  const img = { kind: 'image', name: 'a.png', mime: 'image/png', dataBase64: 'QUJD' };
  const oa = JSON.parse(P.openAiBody('vision-model', history, { attachment: img }));
  const last = oa.messages[oa.messages.length - 1];
  assert.equal(last.content[1].type, 'image_url');
  assert.equal(last.content[1].image_url.url, 'data:image/png;base64,QUJD');
  const gm = JSON.parse(P.geminiBody(history, { attachment: img }));
  assert.equal(gm.contents[0].parts[0].inlineData.mimeType, 'image/png');
  assert.equal(gm.contents[0].parts[0].inlineData.data, 'QUJD');
  const vid = JSON.parse(P.geminiBody(history,
    { attachment: { kind: 'video', name: 'v.mp4', mime: 'video/mp4', dataBase64: 'QUJD' } }));
  assert.equal(vid.contents[0].parts[0].inlineData.mimeType, 'video/mp4');
  const txt = { kind: 'text', name: 'n.txt', textContent: 'محتوى الملف' };
  const oaTxt = JSON.parse(P.openAiBody('m', history, { attachment: txt }));
  assert.match(oaTxt.messages[oaTxt.messages.length - 1].content, /محتوى الملف/);
  const gmTxt = JSON.parse(P.geminiBody(history, { attachment: txt }));
  assert.match(gmTxt.contents[0].parts[0].text, /محتوى الملف/);
  assert.equal(P.attachmentPlaceholder(img), '[صورة مرفقة: a.png]');
  assert.equal(P.defaultAttachmentText('image', 'ar'), 'صف الصورة دي');
  assert.equal(P.defaultAttachmentText('video', 'ar'), 'صف الفيديو ده');
});

test('dynamic model lists: openrouter free-only', () => {
  assert.deepEqual(P.modelsFromResponse(P.providerById('openrouter'),
    { data: [{ id: 'x/y:free' }, { id: 'x/paid' }, { id: 'openrouter/free' }, { id: 'x/y:free' }] }),
    ['openrouter/free', 'x/y:free']);
  assert.deepEqual(P.modelsFromResponse(P.providerById('groq'), {}), []);
});

test('auto-switch order: next with key only, wraps, kinds filter; OFF default', () => {
  const has = (id) => ['mistral', 'qwen', 'gemini'].includes(id);
  assert.deepEqual(P.autoSwitchOrder('groq', has, ['live', 'openai']),
    ['mistral', 'qwen', 'gemini']);
  assert.deepEqual(P.autoSwitchOrder('qwen', has, ['openai']), ['mistral']);
  assert.deepEqual(P.autoSwitchOrder('mistral', () => false, ['live', 'openai']), []);
  assert.equal(P.isQuotaFailure(429, ''), true);
  assert.equal(P.isQuotaFailure(500, 'oops'), false);
  assert.match(app, /settings\.autoSwitch = false/);
  assert.doesNotMatch(html, /id="autoSwitch"[^>]*checked/);
});

test('UI: attach menu (no camera), dictation, picker, CSP, overflow guards', () => {
  for (const id of ['modelPickerBtn', 'pickerList', 'autoSwitch', 'providerSettings',
    'attachBtn', 'attachMenu', 'attachImages', 'attachVideos', 'attachFiles',
    'fileInput', 'attachBar', 'attachThumb', 'attachRemove', 'dictateBtn'])
    assert.ok(html.includes('id="' + id + '"'), id);
  assert.match(html, /الصور/);
  assert.match(html, /مقاطع الفيديو/);
  assert.match(html, /الملفات/);
  assert.doesNotMatch(html, /الكاميرا|capture=/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /worker-src blob:/);
  assert.match(html, /connect-src wss:\/\/generativelanguage\.googleapis\.com/);
  assert.match(html, /img-src 'self' data: blob:/);
  // 360px overflow guards
  assert.match(html, /overflow-x:hidden/);
  assert.match(html, /min-width:0/);
  assert.match(html, /overflow-wrap:anywhere/);
  assert.match(html, /max-width:100%/);
  assert.match(html, /width:76px; height:76px/);
  assert.match(app, /pickerItem/);
  assert.match(app, /'✓'/);
  assert.match(app, /providerBox/);
  assert.match(app, /testProvider/);
  assert.match(app, /tryTextChain/);
  assert.match(app, /بدّلت تلقائياً/);
  assert.match(app, /speakReply\(reply/, 'auto-read typed reply');
  assert.match(app, /autoRead/, 'auto-read toggle');
  assert.match(app, /readBtn|اسمع الرد/, 'read-aloud button');
  assert.match(app, /switchVersion/, 'top version switcher');
  assert.match(app, /geminiTypedRequest/, 'typed fallback chain');
  assert.match(app, /bridge\.saveKey\(prov\.id, v\)/);
  // dictation inserts into the box, never auto-sends
  assert.match(app, /transcribeAudio/);
  assert.match(app, /box\.value =/);
  assert.match(app, /محتاج مفتاح Gemini/);
  // request lock + history rollback + bridge timeout + back handling
  assert.match(app, /if \(pending\) return/);
  assert.match(app, /rollbackHistory\(entry\)/);
  assert.match(app, /60000/);
  assert.match(app, /__handleBack/);
  assert.match(app, /URL\.revokeObjectURL\(url\)/);
  assert.doesNotMatch(app, /\$\('orb'\)\.id/);
});

test('native: whitelist sync, executor, caps, file chooser, back, no System.exit', () => {
  assert.match(java, /ALLOWED_HOSTS/);
  for (const host of P.ALLOWED_HOSTS) assert.ok(java.includes('"' + host + '"'), host);
  for (const host of P.KEY_URL_HOSTS) assert.ok(java.includes('"' + host + '"'), host);
  for (const gone of ['api.anthropic.com', 'api.openai.com', 'api.deepseek.com', 'models.github.ai'])
    assert.ok(!java.includes('"' + gone + '"'), gone);
  assert.match(java, /setInstanceFollowRedirects\(false\)/);
  assert.match(java, /validKeyName/);
  assert.match(java, /ExecutorService/);
  assert.doesNotMatch(java, /new Thread\(/);
  assert.match(java, /MAX_REQUEST_CHARS = 24 \* 1024 \* 1024/);
  assert.match(java, /MAX_RESPONSE_BYTES = 2 \* 1024 \* 1024/);
  assert.match(java, /onShowFileChooser/);
  assert.match(java, /isAllowedKeyUrl/);
  assert.match(java, /webAlive\(\)/);
  assert.match(java, /__handleBack/);
  assert.match(java, /moveTaskToBack\(true\)/);
  assert.match(java, /finishAndRemoveTask\(\)/);
  assert.doesNotMatch(java, /System\.exit/);
  // mic permission flow regressions
  assert.match(java, /pendingPermissionRequest = request/);
  assert.match(java, /onRequestPermissionsResult/);
  assert.match(java, /showMicExplanation/);
  assert.match(java, /setTextZoom\(100\)/);
  assert.match(app, /ensureNativeMic\(\)\.then/);
  assert.match(app, /__micPermissionResult/);
  assert.match(app, /secureContext|isSecureContext/);
  assert.match(app, /binaryType = 'arraybuffer'/);
  assert.match(app, /x-goog-api-key/);
  assert.match(app, /nextPageToken/);
});

test('native TTS: Android TextToSpeech bridge, callbacks, lifecycle, guidance', () => {
  assert.match(java, /android\.speech\.tts\.TextToSpeech/);
  assert.match(java, /UtteranceProgressListener/);
  assert.match(java, /public boolean ttsAvailable\(\)/);
  assert.match(java, /public String ttsStatus\(String lang\)/);
  assert.match(java, /public boolean ttsSpeak\(String text, String lang, String utteranceId, boolean flush\)/);
  assert.match(java, /public void ttsStop\(\)/);
  assert.match(java, /QUEUE_FLUSH/);
  assert.match(java, /QUEUE_ADD/);
  assert.match(java, /new Locale\("ar", "EG"\)/);
  assert.match(java, /Locale\.US/);
  assert.match(java, /LANG_MISSING_DATA/);
  assert.match(java, /__ttsEvent/);
  assert.match(java, /tts\.shutdown\(\)/);
  assert.match(java, /TTS_SETTINGS/);
  assert.match(app, /hasNativeTts/);
  assert.match(app, /bridge\.ttsSpeak\(chunk, ttsLang/);
  assert.match(app, /bridge\.ttsStop\(\)/);
  assert.match(app, /window\.__ttsEvent/);
  assert.match(app, /مفيش صوت عربي مثبّت/);
  assert.doesNotMatch(app, /صوت الجهاز مش متاح في المتصفح الداخلي/);
});

test('version: env-overridable name, code present, sdk pinned, debug signing kept', () => {
  assert.match(gradle, /NONI_VERSION_NAME/);
  assert.match(gradle, /versionName noniVersionName/);
  const code = gradle.match(/versionCode (\d+)/);
  assert.ok(code && Number(code[1]) >= 18, 'versionCode');
  assert.match(gradle, /compileSdk 34/);
  assert.match(gradle, /targetSdk 34/);
  assert.doesNotMatch(gradle, /signingConfig/);
});

test('image flow simulated: mime/base64/data-url + vision auto-select per provider', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  assert.equal(P.normalizeImageMime('x.jpg', 'image/jpg'), 'image/jpeg');
  assert.equal(P.normalizeImageMime('x.PNG', ''), 'image/png');
  assert.equal(P.normalizeImageMime('x.heic', 'image/heic'), '');
  assert.equal(P.cleanBase64('data:image/png;base64, ' + png + '\n'), png);
  const att = { kind: 'image', name: 'x.jpg', mime: 'image/jpg', dataBase64: png };
  const hist = [{ role: 'user', content: 'صف الصورة [صورة مرفقة: x.jpg]' }];
  // Gemini inlineData
  const g = JSON.parse(P.geminiBody(hist, { language: 'ar', attachment: att }));
  const gp = g.contents[0].parts;
  assert.equal(gp[0].inlineData.mimeType, 'image/jpeg');
  assert.equal(gp[0].inlineData.data, png);
  // OpenAI-compatible providers: image_url data URL, vision model auto-picked
  const cases = {
    groq: 'meta-llama/llama-4-scout-17b-16e-instruct',
    openrouter: 'qwen/qwen2.5-vl-72b-instruct:free',
    mistral: 'pixtral-12b-2409',
    nvidia: 'meta/llama-3.2-90b-vision-instruct',
    qwen: 'qwen-vl-plus'
  };
  for (const [id, vision] of Object.entries(cases)) {
    assert.equal(P.visionModelFor(id, []), vision, id + ' default vision');
    assert.equal(P.supportsAttachment(id, vision, 'image').ok, true, id);
    const body = JSON.parse(P.openAiBody(vision, hist, { language: 'ar', attachment: att }));
    const content = body.messages[body.messages.length - 1].content;
    assert.equal(content[1].type, 'image_url', id);
    assert.equal(content[1].image_url.url, 'data:image/jpeg;base64,' + png, id);
  }
  // blind models are gated with a clear reason, never silently sent
  assert.equal(P.supportsAttachment('groq', 'openai/gpt-oss-120b', 'image').ok, false);
  assert.match(P.supportsAttachment('groq', 'openai/gpt-oss-120b', 'image').reason, /مش بيشوف صور/);
  assert.equal(P.visionModelFor('cerebras', []), '');
  assert.match(app, /ensureVisionModel/);
  assert.match(app, /لموديل رؤية/);
});

test('0.1.11 latency: no pre-connect fetch, parallel start, Gemini TTS fallback', () => {
  assert.equal(P.PLAYBACK_LEAD_MS, 10);
  // Simulated added latency: batching avg = chunk/2, playback lead fixed.
  const before = 100 / 2 + 30; // 100ms batch avg + 30ms desktop lead
  const after = P.LIVE_CHUNK_MS / 2 + P.PLAYBACK_LEAD_MS;
  assert.equal(before, 80); assert.equal(after, 26);
  assert.match(app, /Promise\.all\(\[\s*startCapture/);
  assert.doesNotMatch(app, /var prepare =/);
  assert.match(app, /speakGeminiTts/);
  assert.match(app, /ttsLangAvailable/);
  const models = P.ttsModelsFrom([{name:'models/gemini-2.5-flash-preview-tts'},
    {name:'models/gemini-3.1-flash-tts-preview'},{name:'models/gemini-3.8-flash'}]);
  assert.equal(models[0], 'gemini-3.1-flash-tts-preview');
  const body = JSON.parse(P.ttsBody('أهلاً', 'Aoede', 'ar'));
  assert.deepEqual(body.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(body.generationConfig.speechConfig.languageCode, 'ar-EG');
  const audio = P.geminiAudioFrom({candidates:[{content:{parts:[
    {inlineData:{data:'QUJD', mimeType:'audio/L16;codec=pcm;rate=24000'}}]}}]});
  assert.equal(audio.sampleRate, 24000);
});

test('0.1.13 android plain setup, cache, plain retry, TTS parse, history', () => {
  const fs2 = require('node:fs'); const path2 = require('node:path');
  const root2 = path2.join(__dirname, '..');
  const s = P.setupMessage('gemini-2.5-flash-native-audio-latest','Aoede','ar').setup;
  assert.equal(s.generationConfig.thinkingConfig, undefined);
  assert.equal(s.realtimeInputConfig, undefined);
  assert.equal(P.splitSentences('أ'.repeat(50)+'. '+'ب'.repeat(50)+'؟').length,2);
  const app = fs2.readFileSync(path2.join(root2,'android/app/src/main/assets/app.js'),'utf8');
  assert.match(app, /JSON\.parse\(\(r && r\.body\)/);
  assert.match(app, /24\*3600\*1000/);
  assert.match(app, /tier !== 'plain'/);
  assert.match(app, /startCapture\(function \(base64\) \{\s*if \(session && session\.ws\.readyState/);
  assert.match(app, /sampleRate: 24000/);
  assert.match(app, /history = history\.slice\(-12\)/);
  assert.doesNotMatch(app, /var wait = setInterval/);
});

test('0.1.14 android TTS joins + diag counters, no VAD/thinking', () => {
  const app = fs.readFileSync(path.join(root,'android/app/src/main/assets/app.js'),'utf8');
  assert.match(app, /processTtsSamples/);
  assert.match(app, /joinGapMs: i \? P\.TTS_JOIN_GAP_MS : 0/);
  assert.match(app, /diag\.ttsGapsMs\.push/);
  assert.match(app, /diag\.liveConnectMs/);
  assert.doesNotMatch(app, /thinkingBudget|realtimeInputConfig/);
  const html = fs.readFileSync(path.join(root,'android/app/src/main/assets/index.html'),'utf8');
  assert.match(html, /id="diagText"/); assert.match(html, /id="diagCopyBtn"/);
});

test('0.1.15 android newest live, ladder, ring/barge', () => {
  const fs = require('fs');
  const P = require('../android/app/src/main/assets/protocol.js');
  assert.equal(P.LIVE_MODELS[0], 'gemini-4-live');
  const full = P.setupMessage('gemini-4-live','Aoede','ar','full','h').setup;
  assert.equal(full.sessionResumption.handle, 'h');
  assert.equal(full.contextWindowCompression.slidingWindow.targetTokens, 10000);
  const app = fs.readFileSync(__dirname + '/../android/app/src/main/assets/app.js','utf8');
  assert.match(app, /class Ring extends AudioWorkletProcessor/);
  assert.match(app, /function bargeIn/);
  assert.match(app, /autoGainControl: true/);
});
