'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
global.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
global.atob = (s) => Buffer.from(s, 'base64').toString('binary');
const P = require('../src/live-protocol.js');
const root = path.join(__dirname, '..');

test('provider registry pruned to working free-key providers only', () => {
  assert.deepStrictEqual(P.PROVIDERS.map((p) => p.id),
    ['gemini', 'groq', 'openrouter', 'mistral', 'cerebras', 'nvidia', 'qwen']);
  for (const gone of ['claude', 'openai', 'deepseek', 'github']) {
    assert.strictEqual(P.providerById(gone), null, gone + ' removed');
  }
  for (const p of P.PROVIDERS) {
    assert.ok(p.baseUrl.startsWith('https://'), p.id);
    assert.ok(p.keyUrl.startsWith('https://'), p.id);
    assert.ok(p.defaultModels.length > 0, p.id + ' has a default model');
  }
  assert.strictEqual(P.resolveProviderId('claude'), 'gemini');
  assert.strictEqual(P.resolveProviderId('github'), 'gemini');
  assert.strictEqual(P.resolveProviderId('groq'), 'groq');
  assert.strictEqual(P.resolveProviderId(undefined), 'gemini');
});

test('honest mode labels: live voice only for gemini', () => {
  assert.match(P.providerById('gemini').modeLabel, /🎙 صوت فوري/);
  for (const p of P.PROVIDERS.slice(1)) {
    assert.match(p.modeLabel, /✍ كتابة \+ صوت الجهاز/, p.id);
    assert.doesNotMatch(p.modeLabel, /صوت فوري/, p.id);
  }
});

test('provider status text: ok / error reason / no key / untested', () => {
  assert.strictEqual(P.providerStatusText({ state: 'ok' }, true), '✅ شغال');
  assert.match(P.providerStatusText({ state: 'error', reason: 'المفتاح مش مقبول' }, true),
    /^❌ المفتاح مش مقبول$/);
  assert.strictEqual(P.providerStatusText({ state: 'ok' }, false), 'مفيش مفتاح');
  assert.strictEqual(P.providerStatusText(null, true), 'لم يُختبر');
  assert.strictEqual(P.providerStatusText({}, true), 'لم يُختبر');
});

test('auto-switch order: current first, keyed only, gemini typed included', () => {
  const hasKeys = { gemini: true, groq: true, qwen: true, mistral: false };
  const modelOf = (id) => (id === 'qwen' ? '' : 'm-' + id);
  assert.deepStrictEqual(P.autoSwitchOrder('groq', hasKeys, modelOf), ['groq', 'gemini']);
  assert.deepStrictEqual(P.autoSwitchOrder('gemini', hasKeys, modelOf), ['gemini', 'groq']);
  assert.deepStrictEqual(P.autoSwitchOrder('cerebras', {}, modelOf), []);
});

test('setup message + live audio helpers still work', () => {
  const s = P.buildSetup({ model: P.MODELS[0], voice: 'Kore', language: 'ar' }).setup;
  assert.strictEqual(s.model, 'models/' + P.MODELS[0]);
  assert.deepStrictEqual(s.generationConfig.responseModalities, ['AUDIO']);
  assert.match(s.systemInstruction.parts[0].text, /نوني/);
  assert.strictEqual(P.buildAudioChunk('AAAA').realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  assert.strictEqual(P.buildTextTurn('ازيك').clientContent.turns[0].parts[0].text, 'ازيك');
  const pcm = P.floatToPcm16(new Float32Array([0, 0.5, -0.5, 2, -2]));
  assert.deepStrictEqual([...pcm], [0, 16384, -16384, 32767, -32768]);
  assert.strictEqual(P.downsample(new Float32Array(4800).fill(0.25), 48000, 16000).length, 1600);
  assert.deepStrictEqual([...P.base64ToBytes(P.bytesToBase64(new Uint8Array([1, 250])))], [1, 250]);
  assert.strictEqual(P.levelOf(new Float32Array(100)), 0);
  assert.ok(P.levelOf(new Float32Array(100).fill(0.3)) > 0.5);
  assert.deepStrictEqual(P.liveModelsFrom([
    { name: 'models/gemini-x', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-y-live', supportedGenerationMethods: [] },
    { name: 'models/gemini-z', supportedGenerationMethods: ['bidiGenerateContent'] }
  ]), ['gemini-y-live', 'gemini-z']);
});

test('english typed chat: system prompt follows selected language', () => {
  const en = P.buildOpenAIRequest({ model: 'm', language: 'en', messages: [{ role: 'user', content: 'hi' }] });
  assert.match(en.messages[0].content, /Speak English/);
  const ar = P.buildGeminiRequest({ model: 'm', language: 'ar', messages: [{ role: 'user', content: 'ازيك' }] });
  assert.match(ar.systemInstruction.parts[0].text, /العربي المصري/);
  assert.match(P.systemInstruction('en'), /Speak English/);
});

test('vision gating by provider flag and model name', () => {
  assert.strictEqual(P.canUseVision('gemini', 'anything'), true);
  assert.strictEqual(P.canUseVision('cerebras', 'llama-3.3-70b'), false);
  assert.strictEqual(P.canUseVision('groq', 'openai/gpt-oss-120b'), false);
  assert.strictEqual(P.canUseVision('groq', 'meta-llama/llama-4-scout-17b-16e-instruct'), true);
  assert.strictEqual(P.canUseVision('openrouter', 'openrouter/free'), false);
  assert.strictEqual(P.canUseVision('openrouter', 'qwen/qwen2.5-vl-72b-instruct:free'), true);
  assert.strictEqual(P.canUseVision('mistral', 'mistral-small-latest'), false);
  assert.strictEqual(P.canUseVision('mistral', 'pixtral-12b-2409'), true);
  assert.strictEqual(P.canUseVision('nvidia', 'meta/llama-3.3-70b-instruct'), false);
  assert.strictEqual(P.canUseVision('nvidia', 'meta/llama-3.2-90b-vision-instruct'), true);
  assert.strictEqual(P.canUseVision('qwen', 'qwen-plus'), false);
  assert.strictEqual(P.canUseVision('qwen', 'qwen-vl-plus'), true);
  assert.match(P.visionHintAr('mistral', 'mistral-small-latest'), /Pixtral/);
});

test('attachment validation: limits, video/pdf gemini-only, blind model reason', () => {
  const img = { kind: 'image', name: 'a.png', mimeType: 'image/png', size: 1000 };
  assert.strictEqual(P.validateAttachment('gemini', 'm', img).ok, true);
  assert.strictEqual(P.validateAttachment('cerebras', 'm', img).ok, false);
  assert.match(P.validateAttachment('groq', 'openai/gpt-oss-120b', img).reason, /Scout/);
  assert.strictEqual(P.validateAttachment('gemini', 'm',
    { ...img, size: P.ATTACH_LIMITS.image + 1 }).ok, false);
  const video = { kind: 'video', name: 'v.mp4', mimeType: 'video/mp4', size: 1000 };
  assert.strictEqual(P.validateAttachment('gemini', 'm', video).ok, true);
  assert.match(P.validateAttachment('groq', 'meta-llama/llama-4-scout-17b-16e-instruct', video).reason,
    /Gemini بس.*15MB/);
  assert.strictEqual(P.validateAttachment('gemini', 'm',
    { ...video, size: P.ATTACH_LIMITS.video + 1 }).ok, false);
  const pdf = { kind: 'pdf', name: 'f.pdf', mimeType: 'application/pdf', size: 1000 };
  assert.strictEqual(P.validateAttachment('gemini', 'm', pdf).ok, true);
  assert.match(P.validateAttachment('qwen', 'qwen-vl-plus', pdf).reason, /Gemini بس/);
  const txt = { kind: 'text', name: 'f.txt', mimeType: 'text/plain', size: 1000, text: 'x' };
  assert.strictEqual(P.validateAttachment('cerebras', 'm', txt).ok, true);
  assert.strictEqual(P.validateAttachment('cerebras', 'm',
    { ...txt, size: P.ATTACH_LIMITS.text + 1 }).ok, false);
  assert.strictEqual(P.defaultPromptFor(img, 'ar'), 'صف الصورة دي');
  assert.strictEqual(P.defaultPromptFor(video, 'ar'), 'صف الفيديو ده');
});

test('attachment payloads: gemini inlineData, compatible image_url, text inlined', () => {
  const img = { kind: 'image', name: 'a.png', mimeType: 'image/png', size: 3, dataBase64: 'QUJD' };
  const g = P.buildGeminiRequest({ model: 'gemini-2.5-flash-native-audio-latest', language: 'ar',
    messages: [{ role: 'user', content: 'صف الصورة دي' }], attachment: img });
  assert.deepStrictEqual(g.contents[0].parts[1],
    { inlineData: { mimeType: 'image/png', data: 'QUJD' } });
  assert.strictEqual(P.geminiTypedModel('gemini-2.5-flash-native-audio-latest'), P.GEMINI_TYPED_MODEL);
  assert.strictEqual(P.geminiTypedModel('gemini-2.5-pro'), 'gemini-2.5-pro');

  const video = { kind: 'video', name: 'v.mp4', mimeType: 'video/mp4', size: 3, dataBase64: 'QUJD' };
  const gv = P.buildGeminiRequest({ model: 'm', language: 'ar',
    messages: [{ role: 'user', content: 'صف الفيديو ده' }], attachment: video });
  assert.strictEqual(gv.contents[0].parts[1].inlineData.mimeType, 'video/mp4');

  const o = P.buildOpenAIRequest({ model: 'qwen-vl-plus', language: 'ar',
    messages: [{ role: 'assistant', content: 'تمام' }, { role: 'user', content: 'ايه ده؟' }],
    attachment: img });
  const last = o.messages[o.messages.length - 1];
  assert.strictEqual(last.content[0].type, 'text');
  assert.strictEqual(last.content[1].type, 'image_url');
  assert.strictEqual(last.content[1].image_url.url, 'data:image/png;base64,QUJD');

  const txt = { kind: 'text', name: 'notes.txt', mimeType: 'text/plain', size: 5, text: 'hello' };
  const ot = P.buildOpenAIRequest({ model: 'm', language: 'ar',
    messages: [{ role: 'user', content: 'لخص' }], attachment: txt });
  assert.match(ot.messages[1].content, /notes\.txt/);
  assert.match(ot.messages[1].content, /hello/);
  const gt = P.buildGeminiRequest({ model: 'm', language: 'ar',
    messages: [{ role: 'user', content: 'لخص' }], attachment: txt });
  assert.match(gt.contents[0].parts[0].text, /hello/);
});

test('history stores placeholder only, never base64 or file body', () => {
  const img = { kind: 'image', name: 'a.png', dataBase64: 'QUJDREVGRw==' };
  const h = P.historyContentFor('صف الصورة دي', img);
  assert.match(h, /\[مرفق: a\.png\]/);
  assert.doesNotMatch(h, /QUJD/);
  const txt = { kind: 'text', name: 'n.txt', text: 'SECRET-FILE-BODY' };
  assert.doesNotMatch(P.historyContentFor('لخص', txt), /SECRET-FILE-BODY/);
});

test('exact provider errors: arabic class + provider message, never bare code', () => {
  const e401 = P.parseProviderError(401, { error: { message: 'Invalid API Key provided' } });
  assert.match(e401.display, /المفتاح مش مقبول/);
  assert.match(e401.display, /Invalid API Key provided/);
  assert.match(e401.display, /HTTP 401/);
  const e429 = P.parseProviderError(429,
    { error: { message: 'Rate limit reached for model x', code: 'rate_limit' } });
  assert.match(e429.display, /حد الاستخدام/);
  assert.match(e429.display, /Rate limit reached/);
  const e404 = P.parseProviderError(404, { error: { message: 'model not found: foo' } });
  assert.match(e404.display, /الموديل مش متاح/);
  const eStr = P.parseProviderError(400, { error: 'bad request detail' });
  assert.match(eStr.display, /bad request detail/);
  const eLong = P.parseProviderError(500, { error: { message: 'x'.repeat(500) } });
  assert.ok(eLong.providerMessage.length <= 301);
  assert.match(eLong.display, /مشكلة مؤقتة/);
  assert.match(P.emptyReplyError().display, /رد فاضي/);
  assert.strictEqual(P.extractOpenAIText({ choices: [{ message: { content: null } }] }), '');
  assert.strictEqual(P.extractOpenAIText({ choices: [{}] }), '');
  assert.strictEqual(P.extractGeminiText({ candidates: [{ content: { parts: [{ text: 'أهلاً' }] } }] }), 'أهلاً');
  assert.strictEqual(P.extractGeminiText({}), '');
});

test('SSRF: cleanBaseUrl blocks local/private/non-https, allows public https', () => {
  assert.strictEqual(P.cleanBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  for (const bad of [
    'http://api.example.com/v1',
    'https://localhost/v1',
    'https://127.0.0.1/v1',
    'https://2130706433/v1',
    'https://10.0.0.5/v1',
    'https://172.16.1.1/v1',
    'https://192.168.1.1/v1',
    'https://169.254.169.254/latest',
    'https://100.64.1.1/v1',
    'https://[::1]/v1',
    'https://[fe80::1]/v1',
    'https://[fd00::1]/v1',
    'https://printer.local/v1',
    'https://user:pass@api.example.com/v1',
    'not a url', ''
  ]) {
    assert.throws(() => P.cleanBaseUrl(bad), /رابط الخدمة/, bad);
  }
});

test('models from response + openrouter free filter', () => {
  assert.deepStrictEqual(P.modelsFromResponse({ data: [{ id: 'a' }, { id: 'b' }, { id: 'a' }] }), ['a', 'b']);
  assert.deepStrictEqual(P.modelsFromResponse(null), []);
  assert.deepStrictEqual(
    P.preferFreeModels('openrouter', ['openai/gpt-x', 'qwen/qwen3:free', 'openrouter/free']),
    ['qwen/qwen3:free', 'openrouter/free']);
});

test('mic attempts + arabic mic errors + wav encoder for dictation', () => {
  const a = P.micAttempts('mic-123');
  assert.strictEqual(a.length, 3);
  assert.deepStrictEqual(a[0].audio.deviceId, { exact: 'mic-123' });
  assert.ok(!JSON.stringify(a).includes('sampleRate'));
  const e = new Error('denied'); e.name = 'NotAllowedError';
  assert.match(P.micErrorAr(e), /الخصوصية/);
  const wav = P.encodeWavPcm16(new Float32Array([0, 0.5, -0.5]), 16000);
  assert.strictEqual(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.strictEqual(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  assert.strictEqual(wav.length, 44 + 6);
});

test('desktop wiring: shared protocol, attach menu, dictation, sandbox, version-agnostic', () => {
  const html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8');
  assert.match(html, /shared\/protocol\.js/);
  assert.match(html, /الصور/);
  assert.match(html, /مقاطع الفيديو/);
  assert.match(html, /الملفات/);
  assert.match(html, /dictateBtn/);
  assert.doesNotMatch(html, /capture=/, 'no camera capture');
  assert.doesNotMatch(html, /Noni Live \d+\.\d+\.\d+/, 'version is dynamic, not hardcoded');
  const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.match(main, /sandbox: true/);
  assert.match(main, /will-navigate/);
  assert.match(main, /setWindowOpenHandler/);
  assert.match(main, /provider === 'gemini' \? readKey\('gemini'\) : null/);
  assert.match(main, /m\?\.content/);
  const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  assert.doesNotMatch(app, /يا أيمن/, 'no hardcoded name in voice preview');
  assert.match(app, /20000/, 'ws connect timeout');
  assert.match(app, /wsIntentionalClose/);
  assert.match(app, /getChannelData\(0\)\.slice\(0\)/);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.match(pkg.scripts.test, /^node --test tests\//);
  assert.ok(pkg.build.files.includes('shared/**/*'));
  const gitignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  assert.doesNotMatch(gitignore, /package-lock/);
  assert.ok(fs.existsSync(path.join(root, 'LICENSE')));
});

test('0.1.9 gemini typed chain: closed 2.5-flash replaced, ranked from key list', () => {
  assert.equal(P.GEMINI_TYPED_MODEL, 'gemini-3.5-flash-lite');
  const list = [
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.5-flash-native-audio-latest', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] }
  ];
  const ranked = P.geminiTextModelsFrom(list);
  assert.equal(ranked[0], 'gemini-3.5-flash-lite');
  assert.ok(!ranked.some((m) => /native-audio|embedding|tts/.test(m)));
  const chain = P.geminiTypedChain('gemini-2.5-flash', list);
  assert.equal(chain[0], 'gemini-2.5-flash', 'explicit choice tried first');
  assert.equal(chain[1], 'gemini-3.5-flash-lite', 'then working fallback on 404');
  assert.ok(P.isModelUnavailable(404, 'no longer available to new users'));
  assert.ok(!P.isModelUnavailable(429, 'quota'));
  assert.match(P.modelDescAr('gemini', 'gemini-2.5-flash-native-audio-latest'), /صوت فوري/);
  assert.match(P.modelDescAr('groq', 'meta-llama/llama-4-scout-17b'), /صور/);
  const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  assert.match(app, /readBtn/, 'read-aloud button');
  assert.match(app, /autoRead/, 'auto-read toggle');
  assert.match(app, /versionMenu/, 'top version switcher');
  const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.match(main, /geminiGenerate/, 'typed/dictation fallback in main');
  assert.doesNotMatch(main, /GEMINI_TYPED_MODEL\) \+ ':generateContent'/, 'no single closed model for dictation');
});

test('desktop image flow simulated: data URL + inlineData + vision auto-select', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const att = { kind: 'image', name: 'x.jpg', mimeType: 'image/jpg', size: 100, dataBase64: png };
  const msgs = [{ role: 'user', content: 'صف الصورة' }];
  for (const id of ['groq', 'openrouter', 'mistral', 'nvidia', 'qwen']) {
    const vision = P.visionModelFor(id, []);
    assert.ok(vision, id + ' vision default');
    assert.equal(P.canUseVision(id, vision), true, id);
    const body = P.buildOpenAIRequest({ model: vision, language: 'ar', messages: msgs, attachment: att });
    const content = body.messages[body.messages.length - 1].content;
    assert.equal(content[1].image_url.url, 'data:image/jpeg;base64,' + png, id);
  }
  const g = P.buildGeminiRequest({ model: 'gemini-3.5-flash-lite', language: 'ar', messages: msgs, attachment: att });
  assert.equal(g.contents[0].parts[1].inlineData.mimeType, 'image/jpeg');
  assert.equal(g.contents[0].parts[1].inlineData.data, png);
  assert.equal(P.normalizeImageMime('x.webp', ''), 'image/webp');
});

test('0.1.11 latency constants + Gemini TTS helpers (desktop)', () => {
  assert.equal(P.LIVE_CHUNK_MS, 32);
  assert.equal(P.PLAYBACK_LEAD_MS, 10);
  assert.equal(P.LIVE_CHUNK_MS / 2 + P.PLAYBACK_LEAD_MS, 26); // was 80ms
  const models = P.ttsModelsFrom([{name:'models/gemini-2.5-pro-preview-tts'},
    {name:'models/gemini-3.1-flash-tts-preview'}]);
  assert.equal(models[0], 'gemini-3.1-flash-tts-preview');
  const body = P.buildTtsBody('مساء الخير', 'Aoede', 'ar');
  assert.deepEqual(body.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(P.extractGeminiAudio({candidates:[{content:{parts:[
    {inlineData:{data:'QUJD',mimeType:'audio/L16;codec=pcm;rate=24000'}}]}}]}).data, 'QUJD');
  const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  assert.match(app, /latencyHint: 'interactive'/);
  assert.match(app, /speakReply/);
  assert.doesNotMatch(app, /sampleRate \/ 10/);
});

test('0.1.13 plain Live setup restored + sentence TTS + worklet batching', () => {
  const s = P.buildSetup({model:'gemini-2.5-flash-native-audio-latest',voice:'Aoede',language:'ar'}).setup;
  assert.equal(s.generationConfig.thinkingConfig, undefined);
  assert.equal(s.realtimeInputConfig, undefined);
  assert.deepEqual(Object.keys(s).sort(), ['contextWindowCompression','generationConfig','inputAudioTranscription','model','outputAudioTranscription','sessionResumption','systemInstruction']);
  const long='أ'.repeat(50)+'. '+'ب'.repeat(50)+'؟'; assert.equal(P.splitSentences(long).length,2); assert.equal(P.splitSentences('أهلاً. تمام!').length,1);
  const app = fs.readFileSync(path.join(root,'src/app.js'),'utf8');
  assert.match(app, /ensurePlayCtx\(\)/);
  assert.match(app, /this\.target=Math\.round\(sampleRate\*32\/1000\)/);
  assert.doesNotMatch(app, /setInterval\(\(\) => \{\s*if \(!playSources/);
  assert.match(app, /\}, 20000\);/);
  assert.match(app, /connectWithModel\(key, next\)/);
});

test('0.1.14 TTS joins: silence trimmed, fade kills click, loudness normalized, gap measured', () => {
  const sr = 24000;
  const mk = (amp, headMs, tailMs, bodyMs) => {
    const n = Math.round(sr*(headMs+bodyMs+tailMs)/1000), a = new Float32Array(n);
    const from = Math.round(sr*headMs/1000), to = from + Math.round(sr*bodyMs/1000);
    for (let i=from;i<to;i++) a[i] = amp * Math.sin(2*Math.PI*440*i/sr);
    return a;
  };
  // جملتين بمستوى مختلف وصمت 300ms حوالين كل واحدة (زي قياس الفيديو)
  const c1 = P.processTtsSamples(mk(0.05,300,300,800), sr);
  const c2 = P.processTtsSamples(mk(0.5,300,300,800), sr);
  assert.ok(c1.trimmedHeadMs > 250 && c1.trimmedTailMs > 250, 'silence trimmed');
  assert.ok(c1.durationMs < 900 && c2.durationMs < 900, 'chunk back to body+pad');
  // الفجوة الفعلية بين الجمل = وقفة مقصودة 80ms بدل ~600ms صمت ملحوم
  const oldGapMs = 300 + 300, newGapMs = P.TTS_JOIN_GAP_MS + 25 + 25;
  assert.ok(newGapMs <= 130 && newGapMs < oldGapMs / 4, `gap ${oldGapMs} -> ${newGapMs}ms`);
  // fade: أول وآخر عينة قريبين من الصفر = مفيش طقة
  assert.ok(Math.abs(c1.samples[0]) < 0.001 && Math.abs(c1.samples[c1.samples.length-1]) < 0.001);
  assert.ok(Math.abs(c2.samples[0]) < 0.001);
  // تطبيع: RMS الجملتين بقى متقارب رغم فرق 10x في الأصل
  assert.ok(Math.abs(c1.rmsAfter - c2.rmsAfter) / c2.rmsAfter < 0.35,
    `rms ${c1.rmsAfter} vs ${c2.rmsAfter}`);
  const peak = Math.max(...c2.samples.map(Math.abs));
  assert.ok(peak <= 0.96, 'peak ceiling');
  // صمت كامل ما بيكسرش
  assert.equal(P.processTtsSamples(new Float32Array(sr), sr).samples.length, 0);
  // جدولة فورية + عدّادات في النسختين، من غير VAD/thinking
  const app = fs.readFileSync(path.join(root,'src/app.js'),'utf8');
  assert.match(app, /joinGapMs:i\?P\.TTS_JOIN_GAP_MS:0/);
  assert.match(app, /diag\.ttsGapsMs\.push/);
  assert.match(app, /diag\.liveTurnMs/);
  assert.doesNotMatch(app, /thinkingBudget|realtimeInputConfig/);
  const html = fs.readFileSync(path.join(root,'src/index.html'),'utf8');
  assert.match(html, /id="diagText"/); assert.match(html, /id="diagCopyBtn"/);
  const txt = P.diagText({liveConnectMs:900, liveTurnMs:700, ttsFirstSoundMs:1200, ttsGapsMs:[80,95]});
  assert.match(txt, /900 مللي ثانية/); assert.match(txt, /80، 95/);
});

test('0.1.15 newest live first, compression/resumption ladder, ring/barge', () => {
  const P = require('../shared/protocol.js');
  assert.equal(P.MODELS[0], 'gemini-4-live');
  const live = P.liveModelsFrom([
    {name:'models/gemini-2.5-flash-native-audio-latest',supportedGenerationMethods:['bidiGenerateContent']},
    {name:'models/gemini-4-live',supportedGenerationMethods:['bidiGenerateContent']},
    {name:'models/gemini-4-flash',supportedGenerationMethods:['generateContent']}]);
  assert.deepEqual(live, ['gemini-4-live','gemini-2.5-flash-native-audio-latest']);
  const full = P.buildSetup({model:'gemini-4-live',voice:'Aoede',language:'ar',tier:'full',resumeHandle:'h'}).setup;
  assert.equal(full.contextWindowCompression.triggerTokens, 20000);
  assert.equal(full.sessionResumption.handle, 'h');
  assert.deepEqual(full.inputAudioTranscription.languageCodes, ['ar-EG']);
  const plain = P.buildSetup({model:'gemini-4-live',tier:'plain'}).setup;
  assert.equal(plain.contextWindowCompression, undefined);
  const app = require('fs').readFileSync(__dirname + '/../src/app.js','utf8');
  assert.match(app, /class Ring extends AudioWorkletProcessor/);
  assert.match(app, /function bargeIn/);
  assert.match(app, /sessionResumptionUpdate/);
});
