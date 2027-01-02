// Pure protocol helpers for Noni Live (Gemini Live voice + typed/vision REST,
// plus free-key OpenAI-compatible providers). Shared by the Android WebView UI
// and node tests; dependency-free, browser + CommonJS. Chat only, no tools.
//
// 0.1.8 final provider list (working free-key only): gemini, groq, openrouter
// (:free), mistral, cerebras, nvidia, qwen. Claude/OpenAI/DeepSeek/GitHub were
// removed; a saved selection of a removed provider falls back to gemini.
// 0.1.9: gemini-2.5-flash is closed to new users (404 suggests
// gemini-3.5-flash-lite), so the typed default moved and typed requests pick
// a working model from the key's own /models list with a fallback chain.
(function (global) {
  'use strict';

  var LIVE_MODELS = [
    'gemini-4-live', 'gemini-live-1', 'gemini-3.8-live',
    'gemini-3.1-flash-live-preview',
    'gemini-2.5-flash-native-audio-latest',
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-2.5-flash-preview-native-audio-dialog'
  ];

  function modelsUrl(pageToken) {
    var url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=200';
    if (pageToken) url += '&pageToken=' + encodeURIComponent(pageToken);
    return url;
  }

  function wsCloseAr(code, reason) {
    var map = {
      1006: 'الاتصال اتقطع فجأة من غير رد من جوجل — اتأكد من الإنترنت والمفتاح',
      1007: 'جوجل رفضت شكل رسالة الإعداد',
      1008: 'جوجل رفضت الاتصال — الموديل مش متاح لمفتاحك أو الحد المجاني خلص',
      1011: 'خطأ داخلي عند جوجل أو الموديل مش متاح دلوقتي',
      1013: 'جوجل مشغولة دلوقتي، جرب بعد شوية'
    };
    var text = map[code] || 'الاتصال اتقفل';
    return text + ' [كود الإغلاق: ' + (code || 'مش معروف') +
      (reason ? ' | سبب جوجل: ' + reason : '') + ']';
  }

  // Gemini Live sends binary frames; decode ArrayBuffer/views, pass strings.
  function parseWsData(data) {
    var text = null;
    if (typeof data === 'string') text = data;
    else if (data instanceof ArrayBuffer) text = new TextDecoder().decode(data);
    else if (ArrayBuffer.isView && ArrayBuffer.isView(data)) text = new TextDecoder().decode(data);
    if (text === null) return null;
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  function liveUrl(apiKey) {
    return 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' +
      encodeURIComponent(apiKey);
  }

  function systemPrompt(language) {
    return language === 'en'
      ? 'You are Noni, a friendly assistant. Reply in simple English, briefly and clearly. Chat only; never claim to run device commands.'
      : 'انت نوني، مساعدة ودودة. ردي بالعربي المصري البسيط وباختصار ووضوح. دي دردشة بس، ما تنفذيش أوامر على الجهاز.';
  }

  function setupMessage(model, voice, language, tier, resumeHandle) {
    var msg = {
      setup: {
        model: 'models/' + String(model || LIVE_MODELS[0]).replace(/^models\//, ''),
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Aoede' } } }
        },
        systemInstruction: { parts: [{ text: systemPrompt(language) }] },
        inputAudioTranscription: tier === 'plain' ? {} : { languageCodes: [language === 'en' ? 'en-US' : 'ar-EG'] },
        outputAudioTranscription: {}
      }
    };
    if (tier !== 'plain') {
      msg.setup.contextWindowCompression = { triggerTokens: 20000,
        slidingWindow: { targetTokens: 10000 } };
      msg.setup.sessionResumption = resumeHandle ? { handle: resumeHandle } : {};
    }
    return msg;
  }

  function audioChunkMessage(base64Pcm16k) {
    return { realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: base64Pcm16k } } };
  }

  function textTurnMessage(text) {
    return { clientContent: { turns: [{ role: 'user', parts: [{ text: text }] }], turnComplete: true } };
  }

  function downsampleTo16k(input, inputRate) {
    if (inputRate === 16000) return input;
    var ratio = inputRate / 16000;
    var outLength = Math.floor(input.length / ratio);
    var out = new Float32Array(outLength);
    for (var i = 0; i < outLength; i++) {
      var start = Math.floor(i * ratio);
      var end = Math.min(input.length, Math.floor((i + 1) * ratio));
      var sum = 0;
      for (var j = start; j < end; j++) sum += input[j];
      out[i] = sum / Math.max(1, end - start);
    }
    return out;
  }

  function floatToPcm16Base64(float32) {
    var bytes = new Uint8Array(float32.length * 2);
    for (var i = 0; i < float32.length; i++) {
      var s = Math.max(-1, Math.min(1, float32[i]));
      var v = s < 0 ? s * 0x8000 : s * 0x7fff;
      bytes[i * 2] = v & 0xff;
      bytes[i * 2 + 1] = (v >> 8) & 0xff;
    }
    return bytesToBase64(bytes);
  }

  function bytesToBase64(bytes) {
    var bin = '';
    for (var k = 0; k < bytes.length; k += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 8192));
    }
    return btoa(bin);
  }

  function base64ToBytes(base64) {
    var bin = atob(base64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function pcm16Base64ToFloat32(base64) {
    var bin = atob(base64);
    var out = new Float32Array(Math.floor(bin.length / 2));
    for (var i = 0; i < out.length; i++) {
      var v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
      if (v >= 0x8000) v -= 0x10000;
      out[i] = v / 0x8000;
    }
    return out;
  }

  function levelOf(float32) { // RMS, same as desktop shared/protocol.js
    if (!float32.length) return 0; var sum=0;
    for (var i=0;i<float32.length;i++) sum+=float32[i]*float32[i];
    return Math.min(1, Math.sqrt(sum/float32.length)*4);
  }

  var LIVE_CHUNK_MS = 32; // 31 chunks/s: avg batching delay 16ms (was 50ms at 100ms)
  var PLAYBACK_LEAD_MS = 10;
  var TTS_FALLBACK_MODELS = ['gemini-3.1-flash-tts-preview',
    'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];
  function ttsModelsFrom(models) {
    var names = (models || []).map(function (m) {
      return String((m && m.name) || m || '').replace(/^models\//, '');
    }).filter(function (n) { return /tts/i.test(n); });
    function score(n) {
      var v = parseFloat((n.match(/(\d+\.\d+)/) || [0, 0])[1]);
      return (/flash/i.test(n) ? 0 : 100) - v * 10;
    }
    names.sort(function (a, b) { return score(a) - score(b); });
    var out = [];
    names.concat(TTS_FALLBACK_MODELS).forEach(function (n) {
      if (out.indexOf(n) === -1) out.push(n);
    });
    return out;
  }

  var TTS_JOIN_GAP_MS = 80;
  var TTS_FADE_MS = 8;
  function processTtsSamples(input, rate, opts) {
    var o = opts || {}, sr = rate || 24000, src = input || new Float32Array(0);
    var threshold = o.threshold != null ? o.threshold : 0.012;
    var pad = Math.round(sr * (o.padMs != null ? o.padMs : 25) / 1000);
    var first = -1, last = -1, i;
    for (i = 0; i < src.length; i++) if (Math.abs(src[i]) >= threshold) { first = i; break; }
    if (first < 0) return { samples: new Float32Array(0), trimmedHeadMs: Math.round(src.length*1000/sr),
      trimmedTailMs: 0, gain: 1, rmsBefore: 0, rmsAfter: 0, durationMs: 0 };
    for (i = src.length - 1; i >= first; i--) if (Math.abs(src[i]) >= threshold) { last = i; break; }
    var from = Math.max(0, first - pad), to = Math.min(src.length, last + 1 + pad);
    var out = new Float32Array(to - from), sum = 0, peak = 0;
    for (i = first; i <= last; i++) { sum += src[i]*src[i]; if (Math.abs(src[i]) > peak) peak = Math.abs(src[i]); }
    var rms = Math.sqrt(sum / Math.max(1, last - first + 1));
    var target = o.targetRms != null ? o.targetRms : 0.12;
    var gain = rms > 0 ? target / rms : 1;
    gain = Math.max(0.35, Math.min(4, gain));
    if (peak * gain > 0.95) gain = 0.95 / peak;
    var fade = Math.min(Math.round(sr * (o.fadeMs != null ? o.fadeMs : TTS_FADE_MS) / 1000), Math.floor(out.length/2));
    for (i = 0; i < out.length; i++) {
      var g = gain;
      if (fade > 0 && i < fade) { var x = i/fade; g *= 0.5 - 0.5*Math.cos(Math.PI*x); }
      if (fade > 0 && i >= out.length - fade) { var y = (out.length-1-i)/fade; g *= 0.5 - 0.5*Math.cos(Math.PI*y); }
      out[i] = Math.max(-1, Math.min(1, src[from+i] * g));
    }
    return { samples: out, trimmedHeadMs: Math.round(from*1000/sr),
      trimmedTailMs: Math.round((src.length-to)*1000/sr), gain: gain,
      rmsBefore: rms, rmsAfter: rms*gain, durationMs: Math.round(out.length*1000/sr) };
  }
  function diagText(d) {
    d = d || {};
    function ms(v) { return (v == null || !isFinite(v)) ? 'لسه ما اتقاسش' : Math.round(v) + ' مللي ثانية'; }
    var gaps = (d.ttsGapsMs || []).length ? d.ttsGapsMs.map(function(g){return Math.round(g);}).join('، ') + ' مللي ثانية' : 'لسه ما اتقاستش';
    return ['عدّادات قياس الصوت (نوني لايف):',
      '• زمن اتصال Gemini Live: ' + ms(d.liveConnectMs),
      '• أول صوت Live بعد الاتصال: ' + ms(d.liveFirstAudioMs),
      '• زمن رد الدور (من آخر كلامك لأول صوت الرد): ' + ms(d.liveTurnMs),
      '• مرات فراغ بفر الصوت (تقطيع): ' + (d.liveUnderruns || 0),
      '• أول صوت في قراءة الرد المكتوب: ' + ms(d.ttsFirstSoundMs),
      '• فجوات بين جمل القراءة: ' + gaps].join('\n');
  }
  function splitSentences(text){var s=String(text||'').trim();if(!s)return[];
    var parts=s.match(/[^.!؟?\n]+[.!؟?\n]*/g)||[s],out=[],cur='';
    parts.forEach(function(p){if(cur&&(cur.length>=40||cur.length+p.length>240)){out.push(cur.trim());cur=p;}else cur+=p;});
    if(cur.trim())out.push(cur.trim());return out;}
  function ttsBody(text, voice, language) {
    return JSON.stringify({ contents: [{ role: 'user', parts: [{ text: String(text).slice(0, 4000) }] }],
      generationConfig: { responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Aoede' } },
          languageCode: language === 'en' ? 'en-US' : 'ar-EG' } } });
  }
  function geminiAudioFrom(data) {
    var cand = ((data || {}).candidates || [])[0] || {};
    var parts = (cand.content && cand.content.parts) || [];
    for (var i = 0; i < parts.length; i++) {
      var d = parts[i].inlineData || parts[i].inline_data;
      if (d && d.data) {
        var rate = parseInt(((d.mimeType || '').match(/rate=(\d+)/) || [])[1], 10) || 24000;
        return { data: d.data, mimeType: d.mimeType || '', sampleRate: rate };
      }
    }
    return null;
  }
  // ---- audio batching ------------------------------------------------
  // The worklet fires every 128 samples (~375 msg/s at 48kHz). Accumulate raw
  // PCM and emit one downsampled 16k chunk per batchMs (default 100ms ->
  // 10 msg/s), flushing the remainder on stop so the last words are sent.
  function batchSizeFor(inputRate, batchMs) {
    return Math.max(1, Math.round(inputRate * (batchMs || 100) / 1000));
  }
  function createPcmBatcher(opts) {
    opts = opts || {};
    var inputRate = opts.inputRate || 48000;
    var target = batchSizeFor(inputRate, opts.batchMs || 100);
    var onChunk = opts.onChunk || function () {};
    var buf = [];
    var buffered = 0;
    function emit(count) {
      var all = new Float32Array(buffered);
      var off = 0;
      buf.forEach(function (c) { all.set(c, off); off += c.length; });
      var head = all.subarray(0, count);
      var rest = all.subarray(count);
      buf = rest.length ? [rest.slice(0)] : [];
      buffered = rest.length;
      var down = downsampleTo16k(head, inputRate);
      if (down.length) onChunk(floatToPcm16Base64(down));
    }
    return {
      push: function (floats) {
        if (!floats || !floats.length) return;
        buf.push(floats.slice ? floats.slice(0) : floats);
        buffered += floats.length;
        while (buffered >= target) emit(target);
      },
      flush: function () { if (buffered) emit(buffered); },
      reset: function () { buf = []; buffered = 0; },
      pending: function () { return buffered; },
      targetSamples: target
    };
  }

  // Wrap collected PCM16/16k base64 chunks (dictation) as a WAV for Gemini.
  function pcmChunksToWavBase64(chunks, sampleRate) {
    sampleRate = sampleRate || 16000;
    var parts = (chunks || []).map(base64ToBytes);
    var dataLen = parts.reduce(function (n, p) { return n + p.length; }, 0);
    var out = new Uint8Array(44 + dataLen);
    var dv = new DataView(out.buffer);
    function str(off, s) { for (var i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i); }
    str(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); str(8, 'WAVE');
    str(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true); dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, dataLen, true);
    var off = 44;
    parts.forEach(function (p) { out.set(p, off); off += p.length; });
    return bytesToBase64(out);
  }

  function liveModelsFrom(listResponse) {
    var models = Array.isArray(listResponse) ? listResponse
      : ((listResponse && listResponse.models) || []);
    var found = [];
    models.forEach(function (m) {
      var name = String(m.name || '').replace(/^models\//, '');
      var methods = m.supportedGenerationMethods || [];
      var isLive = methods.length ? methods.indexOf('bidiGenerateContent') !== -1 : /live|native-audio/.test(name);
      if (!isLive || /translate|transcribe|tts|robotics/.test(name)) return;
      if (found.indexOf(name) === -1) found.push(name);
    });
    return found.sort(function (a, b) {
      var ia = LIVE_MODELS.indexOf(a), ib = LIVE_MODELS.indexOf(b);
      if (ia === -1) ia = 999; if (ib === -1) ib = 999;
      return ia - ib;
    });
  }

  // ---- Gemini typed/vision model picking (0.1.9) ---------------------------
  // gemini-2.5-flash is closed to new users: generateContent answers 404 and
  // suggests gemini-3.5-flash-lite. So the typed default is 3.5-flash-lite and
  // requests auto-pick from the key's own /models list, trying the next model
  // on 404 / model-unavailable instead of failing the reply.
  var GEMINI_TYPED_DEFAULT = 'gemini-3.5-flash-lite';
  var GEMINI_OLD_TYPED_DEFAULT = 'gemini-2.5-flash'; // closed to new users
  // Static last-resort chain when the key's list cannot be fetched. A name the
  // key cannot use just answers 404 and the chain moves on.
  var GEMINI_TYPED_FALLBACKS = [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.0-flash',
    'gemini-2.0-flash-lite'
  ];

  function geminiModelName(m) {
    var name = typeof m === 'string' ? m : ((m && (m.name || m.id)) || '');
    return String(name).replace(/^models\//, '').trim();
  }
  // A typed/vision candidate: generateContent-capable Gemini text model,
  // never Live/native-audio/TTS/embedding/image/video-generation variants.
  function isGeminiTypedModel(m) {
    var name = geminiModelName(m);
    if (!/^gemini-/.test(name)) return false;
    if (/live|native-audio|tts|embedding|imagen|veo|translate|transcribe|robotics|image-generation/.test(name))
      return false;
    var methods = (m && typeof m === 'object' && m.supportedGenerationMethods) || [];
    if (methods.length && methods.indexOf('generateContent') === -1) return false;
    return true;
  }
  function geminiVersionOf(name) {
    var hit = /^gemini-(\d+)(?:\.(\d+))?/.exec(name);
    if (!hit) return 0;
    return parseInt(hit[1], 10) * 100 + parseInt(hit[2] || '0', 10);
  }
  // Lower is better: 3.5-flash-lite, then newer flash-lite, then flash, then
  // other stable models; pro, then preview/exp last (they can vanish or be
  // closed to a key without notice). Newer version wins inside a tier, and a
  // plain alias beats a dated snapshot of the same model.
  function geminiTypedModelRank(name) {
    name = geminiModelName(name);
    if (name === GEMINI_TYPED_DEFAULT) return -10000;
    var tier;
    if (/-flash-lite\b/.test(name) || /-flash-lite-/.test(name)) tier = 1;
    else if (/-flash\b/.test(name) || /-flash-/.test(name)) tier = 2;
    else if (/-pro\b/.test(name) || /-pro-/.test(name)) tier = 4;
    else tier = 3;
    if (/preview|-exp\b|-exp-/.test(name)) tier = 5;
    var dated = /-\d{2}-\d{4}$|-\d{3}$/.test(name) ? 1 : 0;
    return tier * 10000 - geminiVersionOf(name) * 10 + dated;
  }
  function rankGeminiTypedModels(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (m) {
      var name = geminiModelName(m);
      if (!name || seen[name] || !isGeminiTypedModel(m)) return;
      seen[name] = true;
      out.push(name);
    });
    return out.sort(function (a, b) {
      var d = geminiTypedModelRank(a) - geminiTypedModelRank(b);
      if (d) return d;
      if (a.length !== b.length) return a.length - b.length;
      return a < b ? -1 : (a > b ? 1 : 0);
    });
  }
  // Typed/vision Gemini models from the key's /models list, best first.
  function geminiTypedModelsFrom(listResponse) {
    var models = Array.isArray(listResponse) ? listResponse
      : ((listResponse && listResponse.models) || []);
    return rankGeminiTypedModels(models);
  }
  // Best working typed model in a /models response (or name list), or ''.
  function pickGeminiTypedModel(listOrResponse) {
    var ranked = Array.isArray(listOrResponse)
      ? rankGeminiTypedModels(listOrResponse)
      : geminiTypedModelsFrom(listOrResponse);
    return ranked.length ? ranked[0] : '';
  }
  // Ordered chain to try for one typed request: the current/manual choice
  // first (manual switching is respected), then the key's ranked models, then
  // the static fallbacks — deduped. `discovered` is the ranked name list from
  // the key (may be empty when the list could not be fetched).
  function geminiTypedFallbackChain(current, discovered) {
    var seen = {}, out = [];
    // Rank the union so a stable static fallback still beats a preview/exp
    // model that merely appeared in the key's list.
    [current].concat(rankGeminiTypedModels(
        (discovered || []).concat(GEMINI_TYPED_FALLBACKS)))
      .forEach(function (m) {
        var name = geminiModelName(m);
        if (!name || seen[name]) return;
        seen[name] = true;
        out.push(name);
      });
    return out;
  }
  // 404 / "model unavailable" failures move to the next model in the chain;
  // auth, quota and bad-request failures do not (another model won't fix them).
  function isModelUnavailableError(status, body) {
    if (status === 404) return true;
    var text = providerErrorMessage(body);
    return /not found|does not exist|unknown model|model[^.]*not (available|supported)|no longer available|closed to new users|not available to (new )?users|unsupported model/i
      .test(text);
  }

  // ---- provider registry (final free-key list) ----------------------------
  // kind: live = Gemini (realtime voice + typed/vision REST, same key);
  // openai = OpenAI-compatible /chat/completions + /models (Bearer key).
  // modeLabel is the honest capability label shown everywhere.
  // Manual switching only by default; autoSwitch is OFF unless user turns it on.
  var MODE_LIVE = '🎙 صوت فوري';
  var MODE_TYPED = '✍ كتابة + صوت الجهاز';
  var PROVIDERS = [
    { id: 'gemini', name: 'Gemini', kind: 'live', modeLabel: MODE_LIVE,
      desc: '🎙 صوت فوري Live — تكلم وترد بصوتها على طول، والكتابة والصور بنفس المفتاح',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      keyUrl: 'https://aistudio.google.com/apikey',
      defaultModel: LIVE_MODELS[0], defaultTypedModel: GEMINI_TYPED_DEFAULT },
    { id: 'groq', name: 'Groq', kind: 'openai', modeLabel: MODE_TYPED,
      desc: '✍ كتابة + صوت الجهاز — سريع جداً وموديلات مجانية',
      baseUrl: 'https://api.groq.com/openai/v1',
      keyUrl: 'https://console.groq.com/keys', defaultModel: 'openai/gpt-oss-120b',
      defaultVisionModel: 'meta-llama/llama-4-scout-17b-16e-instruct' },
    { id: 'openrouter', name: 'OpenRouter', kind: 'openai', modeLabel: MODE_TYPED,
      desc: '✍ كتابة + صوت الجهاز — موديلات مجانية كتير (:free) من مكان واحد',
      baseUrl: 'https://openrouter.ai/api/v1',
      keyUrl: 'https://openrouter.ai/keys', defaultModel: 'openrouter/free',
      defaultVisionModel: 'qwen/qwen2.5-vl-72b-instruct:free' },
    { id: 'mistral', name: 'Mistral', kind: 'openai', modeLabel: MODE_TYPED,
      desc: '✍ كتابة + صوت الجهاز — موديلات أوروبية سريعة بحد مجاني',
      baseUrl: 'https://api.mistral.ai/v1',
      keyUrl: 'https://console.mistral.ai/api-keys', defaultModel: 'mistral-small-latest',
      defaultVisionModel: 'pixtral-12b-2409' },
    { id: 'cerebras', name: 'Cerebras', kind: 'openai', modeLabel: MODE_TYPED,
      desc: '✍ كتابة + صوت الجهاز — سرعة عالية جداً',
      baseUrl: 'https://api.cerebras.ai/v1',
      keyUrl: 'https://cloud.cerebras.ai/', defaultModel: 'llama-3.3-70b' },
    { id: 'nvidia', name: 'NVIDIA', kind: 'openai', modeLabel: MODE_TYPED,
      desc: '✍ كتابة + صوت الجهاز — Llama وQwen وMistral بحد مجاني',
      baseUrl: 'https://integrate.api.nvidia.com/v1',
      keyUrl: 'https://build.nvidia.com/', defaultModel: 'meta/llama-3.3-70b-instruct',
      defaultVisionModel: 'meta/llama-3.2-90b-vision-instruct' },
    { id: 'qwen', name: 'Qwen', kind: 'openai', modeLabel: MODE_TYPED,
      desc: '✍ كتابة + صوت الجهاز — موديلات Qwen من Alibaba بحصة مجانية',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      keyUrl: 'https://modelstudio.console.alibabacloud.com', defaultModel: 'qwen-plus',
      defaultVisionModel: 'qwen-vl-plus',
      warn: 'المفتاح مرتبط بمنطقة سنغافورة (العنوان الدولي) عشان الحصة المجانية.' }
  ];
  var REMOVED_PROVIDER_IDS = ['claude', 'openai', 'deepseek', 'github'];

  function providerById(id) {
    for (var i = 0; i < PROVIDERS.length; i++) if (PROVIDERS[i].id === id) return PROVIDERS[i];
    return PROVIDERS[0];
  }
  function isKnownProvider(id) {
    return PROVIDERS.some(function (p) { return p.id === id; });
  }
  // Saved selection of a removed/unknown provider falls back to Gemini.
  function resolveProviderId(saved) {
    return isKnownProvider(saved) ? saved : 'gemini';
  }
  function modeLabelOf(providerOrId) {
    var p = typeof providerOrId === 'string' ? providerById(providerOrId) : providerOrId;
    return (p && p.modeLabel) || MODE_TYPED;
  }

  // Plain-Arabic description of one model version, for the top version
  // switcher. Heuristic by name; always honest about the mode (🎙 Live voice
  // is Gemini-only, everything else is ✍ text + device voice).
  function modelDescAr(providerId, model) {
    var m = String(model || '').toLowerCase();
    if (!m) return MODE_TYPED;
    if (providerId === 'gemini' && /live|native-audio/.test(m))
      return '🎙 صوت فوري — تتكلم وترد بصوتها على طول';
    var bits = [];
    if (providerId === 'gemini') {
      if (/flash-lite/.test(m)) bits.push('✍ سريع وخفيف، مناسب للدردشة اليومية والصور والملفات');
      else if (/flash/.test(m)) bits.push('✍ متوازن بين السرعة والذكاء، وبيشوف الصور والفيديو والملفات');
      else if (/pro/.test(m)) bits.push('✍ الأقوى للأسئلة الصعبة، بس أبطأ وحدّه المجاني أقل');
      else bits.push('✍ كتابة وصور وملفات بنفس مفتاح Gemini');
      if (m === GEMINI_OLD_TYPED_DEFAULT)
        bits.push('اتقفل على المستخدمين الجدد، فممكن يرفض مفتاحك');
    } else if (/vision|[-/]vl\b|pixtral|scout|maverick|internvl|molmo/.test(m)) {
      bits.push('✍ بيشوف الصور ويرد كتابة + صوت الجهاز');
    } else if (/coder|code/.test(m)) {
      bits.push('✍ متخصص في البرمجة والكود + صوت الجهاز');
    } else if (/reason|think|[-/]r1\b|qwq|gpt-oss/.test(m)) {
      bits.push('✍ بيفكر بعمق قبل ما يرد، أقوى في الأسئلة الصعبة وأبطأ شوية + صوت الجهاز');
    } else if (/llama/.test(m)) bits.push('✍ موديل Llama مفتوح، كويس في العربي + صوت الجهاز');
    else if (/qwen/.test(m)) bits.push('✍ موديل Qwen، قوي في العربي والبرمجة + صوت الجهاز');
    else if (/mistral|mixtral|ministral/.test(m)) bits.push('✍ موديل Mistral سريع + صوت الجهاز');
    else if (/gemma/.test(m)) bits.push('✍ موديل Gemma خفيف وسريع + صوت الجهاز');
    else if (/deepseek/.test(m)) bits.push('✍ موديل DeepSeek قوي في التفكير + صوت الجهاز');
    else bits.push(MODE_TYPED);
    var size = /(\d+(?:\.\d+)?)b\b/.exec(m);
    if (size) {
      var b = parseFloat(size[1]);
      if (b >= 100) bits.push('حجم كبير جداً: أذكى وأبطأ');
      else if (b >= 30) bits.push('حجم كبير: أذكى وأبطأ نسبياً');
      else if (b <= 9) bits.push('حجم صغير: أسرع وأخف');
    }
    if (/mini|nano|small|lite|turbo|instant/.test(m) && providerId !== 'gemini')
      bits.push('نسخة خفيفة سريعة');
    if (/large|medium/.test(m) && providerId !== 'gemini')
      bits.push('نسخة أكبر وأقوى');
    if (/:free$/.test(m) || m === 'openrouter/free') bits.push('مجاني');
    if (/preview|-exp\b|-exp-/.test(m))
      bits.push('نسخة تجريبية، ممكن تتغير أو تقف فجأة');
    return bits.join(' — ');
  }

  // Per-provider test status, persisted by the UI:
  // {state:'ok'|'fail', detail:'…', at:epochMs} or null/undefined.
  function providerStatusLabel(status, hasKey) {
    if (!hasKey) return 'مفيش مفتاح';
    if (!status || !status.state) return 'لم يُختبر';
    if (status.state === 'ok') return '✅ شغال' + (status.detail ? ' — ' + status.detail : '');
    return '❌ ' + (status.detail || 'فشل الاختبار');
  }

  // Fixed endpoints only: the native bridge whitelist rejects custom domains,
  // so there is no user-editable baseUrl anymore.
  function chatUrl(provider, model) {
    if (provider.id === 'gemini') {
      return provider.baseUrl + '/models/' +
        encodeURIComponent(String(model || provider.defaultTypedModel).replace(/^models\//, '')) +
        ':generateContent';
    }
    return provider.baseUrl + '/chat/completions';
  }
  function providerModelsUrl(provider) {
    if (provider.id === 'gemini') return modelsUrl('');
    return provider.baseUrl + '/models';
  }

  // Hosts the native bridge may call (https only). Keep in sync with MainActivity.
  var ALLOWED_HOSTS = ['generativelanguage.googleapis.com', 'api.groq.com',
    'openrouter.ai', 'api.mistral.ai', 'api.cerebras.ai',
    'integrate.api.nvidia.com', 'dashscope-intl.aliyuncs.com'];
  function isAllowedUrl(url) {
    try {
      var u = new URL(String(url));
      return u.protocol === 'https:' && ALLOWED_HOSTS.indexOf(u.hostname) !== -1;
    } catch (e) { return false; }
  }
  // "Get a key" links the native side may open externally.
  var KEY_URL_HOSTS = ['aistudio.google.com', 'console.groq.com', 'openrouter.ai',
    'console.mistral.ai', 'cloud.cerebras.ai', 'build.nvidia.com',
    'modelstudio.console.alibabacloud.com'];
  function isAllowedKeyUrl(url) {
    try {
      var u = new URL(String(url));
      return u.protocol === 'https:' && KEY_URL_HOSTS.indexOf(u.hostname) !== -1;
    } catch (e) { return false; }
  }

  function modelsFromResponse(provider, data) {
    var list = Array.isArray(data) ? data : ((data && data.data) || []);
    var out = [];
    list.forEach(function (m) {
      var id = typeof m === 'string' ? m : (m && (m.id || m.name));
      if (!id) return;
      id = String(id);
      if (provider && provider.id === 'openrouter' &&
          !(/:free$/.test(id) || id === 'openrouter/free')) return;
      if (out.indexOf(id) === -1) out.push(id);
    });
    return out.sort();
  }

  function isQuotaFailure(status, body) {
    return status === 429 ||
      /quota|rate.?limit|insufficient|credit|balance|RESOURCE_EXHAUSTED/i.test(String(body || ''));
  }

  // ---- exact provider errors ----------------------------------------------
  // Parse the provider's JSON error and classify it in Arabic, always keeping
  // the provider's exact message (truncated) — never just an HTTP code.
  function providerErrorMessage(body) {
    if (!body) return '';
    var data = body;
    if (typeof body === 'string') {
      try { data = JSON.parse(body); } catch (e) { return body.trim().slice(0, 300); }
    }
    if (!data || typeof data !== 'object') return String(data).slice(0, 300);
    var err = data.error;
    if (typeof err === 'string' && err) return err.slice(0, 300);
    if (err && typeof err === 'object') {
      var msg = err.message || err.msg || err.detail || '';
      var code = err.code || err.status || err.type || '';
      if (msg) return (String(msg) + (code && String(msg).indexOf(String(code)) === -1
        ? ' [' + code + ']' : '')).slice(0, 300);
    }
    var top = data.message || data.detail || data.msg || '';
    if (typeof top === 'string' && top) return top.slice(0, 300);
    return JSON.stringify(data).slice(0, 300);
  }

  function classifyError(status, exact) {
    var text = String(exact || '');
    if (status === 401 || status === 403 ||
        /api.?key|unauthorized|invalid.*key|permission|forbidden/i.test(text))
      return { category: 'auth', ar: 'المفتاح مرفوض أو مش مفعّل — اتأكد إنك نسخته صح وإن الخدمة مفعّلة لحسابك' };
    if (isQuotaFailure(status, text))
      return { category: 'quota', ar: 'الحد المجاني/المعدل خلص دلوقتي — استنى شوية أو بدّل المزود يدوياً' };
    if (status === 404 || /not found|does not exist|unknown model|model.*not/i.test(text))
      return { category: 'model', ar: 'الموديل ده مش موجود أو مش متاح لمفتاحك — اختبر الاتصال واختار موديل من القائمة' };
    if (status === 400 || /invalid|bad request|unsupported/i.test(text))
      return { category: 'bad-request', ar: 'الخدمة رفضت شكل الطلب — ممكن الموديل مش بيدعم النوع ده من الرسائل أو المرفقات' };
    if (status >= 500)
      return { category: 'server', ar: 'خطأ عند الخدمة نفسها دلوقتي — جرب تاني بعد شوية' };
    if (!status)
      return { category: 'network', ar: 'مفيش رد من الخدمة — اتأكد من الإنترنت وجرب تاني' };
    return { category: 'other', ar: 'الخدمة ردت بخطأ' };
  }

  // Full user-facing error: Arabic classification + exact provider message.
  function formatProviderError(providerName, status, body) {
    var exact = providerErrorMessage(body);
    var c = classifyError(status, exact);
    var out = (providerName ? providerName + ': ' : '') + c.ar;
    if (status) out += ' (HTTP ' + status + ')';
    if (exact) out += ' — رد الخدمة بالحرف: ' + exact;
    return out;
  }

  function emptyReplyError(providerName) {
    return (providerName || 'الخدمة') +
      ' ردت من غير أي نص (رد فاضي) — ده مش نجاح؛ جرب تاني أو بدّل الموديل/المزود يدوياً.';
  }

  // Order to try when auto-switch is ON (it is OFF by default): providers
  // after current (wrapping) that have a saved key. kinds filters by kind.
  function autoSwitchOrder(currentId, hasKey, kinds) {
    var idx = 0;
    PROVIDERS.forEach(function (p, i) { if (p.id === currentId) idx = i; });
    var out = [];
    for (var n = 1; n <= PROVIDERS.length; n++) {
      var p = PROVIDERS[(idx + n) % PROVIDERS.length];
      if (p.id === currentId) continue;
      if (kinds && kinds.indexOf(p.kind) === -1) continue;
      if (hasKey && !hasKey(p.id)) continue;
      out.push(p.id);
    }
    return out;
  }

  // ---- attachments ----------------------------------------------------------
  var IMAGE_MAX_BYTES = 4 * 1024 * 1024;
  var VIDEO_MAX_BYTES = 15 * 1024 * 1024;
  var TEXT_MAX_BYTES = 200 * 1024;
  var PDF_MAX_BYTES = 4 * 1024 * 1024;
  var AUDIO_MAX_BYTES = 15 * 1024 * 1024;
  var IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  var TEXT_EXTS = ['txt', 'md', 'markdown', 'json', 'csv', 'log', 'xml', 'html', 'htm',
    'css', 'js', 'ts', 'py', 'java', 'kt', 'c', 'cpp', 'h', 'sh', 'yml', 'yaml', 'ini', 'srt'];

  function attachmentKindOf(name, mime) {
    mime = String(mime || '').toLowerCase();
    var ext = String(name || '').toLowerCase().split('.').pop();
    if (IMAGE_MIMES.indexOf(mime) !== -1 ||
        ['png', 'jpg', 'jpeg', 'webp', 'gif'].indexOf(ext) !== -1) return 'image';
    if (mime.indexOf('video/') === 0 ||
        ['mp4', 'mov', 'webm', 'mkv', 'avi', '3gp', 'mpeg', 'mpg'].indexOf(ext) !== -1) return 'video';
    if (mime.indexOf('audio/') === 0 ||
        ['mp3', 'wav', 'm4a', 'ogg', 'opus', 'aac', 'flac'].indexOf(ext) !== -1) return 'audio';
    if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
    if (mime.indexOf('text/') === 0 || TEXT_EXTS.indexOf(ext) !== -1) return 'text';
    return null;
  }

  // {ok:true, kind} or {ok:false, kind, error} with a clear Arabic reason.
  function validateAttachment(file) {
    file = file || {};
    var kind = attachmentKindOf(file.name, file.type);
    var size = file.size || 0;
    if (!kind) return { ok: false, kind: null,
      error: 'نوع الملف ده مش مدعوم — المدعوم: صور (png/jpg/webp/gif)، فيديو، ملفات نصية، PDF، أو صوت.' };
    var limits = { image: IMAGE_MAX_BYTES, video: VIDEO_MAX_BYTES, text: TEXT_MAX_BYTES,
                   pdf: PDF_MAX_BYTES, audio: AUDIO_MAX_BYTES };
    var labels = { image: 'الصورة', video: 'الفيديو', text: 'الملف النصي', pdf: 'ملف PDF', audio: 'الملف الصوتي' };
    if (size > limits[kind]) {
      return { ok: false, kind: kind,
        error: labels[kind] + ' أكبر من الحد المسموح (' +
          Math.round(limits[kind] / 1024 / 1024 * 10) / 10 + 'MB) — اختار ملف أصغر.' };
    }
    return { ok: true, kind: kind };
  }

  // Vision gate by provider/model heuristics.
  function supportsVision(providerId, model) {
    var m = String(model || '').toLowerCase();
    switch (providerId) {
      case 'gemini': return true;
      case 'groq': return /vision|llama-4|scout|maverick/.test(m);
      case 'openrouter':
        return /vision|[-/]vl\b|qwen[^/]*vl|gemini|gpt-4o|pixtral|gemma-3|llama-3\.2[^/]*vision|internvl|molmo/.test(m);
      case 'mistral': return /pixtral|vision/.test(m);
      case 'qwen': return /qwen[^/]*vl|qwen[^/]*vision|qvq/.test(m);
      case 'nvidia': return /vision|[-/]vl\b|neva|phi-[^/]*vision/.test(m);
      case 'cerebras': return false;
      default: return false;
    }
  }

  // Canonical image mime from the file type or extension (image/jpg and
  // empty types from Android pickers must not reach providers as-is).
  function normalizeImageMime(name, mime) {
    mime = String(mime || '').toLowerCase().split(';')[0].trim();
    if (mime === 'image/jpg' || mime === 'image/pjpeg') return 'image/jpeg';
    if (IMAGE_MIMES.indexOf(mime) !== -1) return mime;
    var ext = String(name || '').toLowerCase().split('.').pop();
    return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
             webp: 'image/webp', gif: 'image/gif' }[ext] || '';
  }
  function cleanBase64(data) {
    return String(data || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  }
  // First vision-capable model: discovered list for the key first, then the
  // provider's known vision default. '' when the provider has none.
  function visionModelFor(providerId, candidates) {
    var list = (candidates || []).concat(
      providerById(providerId).defaultVisionModel || []);
    for (var i = 0; i < list.length; i++) {
      if (list[i] && supportsVision(providerId, list[i])) return list[i];
    }
    return '';
  }

  // Can this provider/model take this attachment kind? {ok, reason}
  function supportsAttachment(providerId, model, kind) {
    var prov = providerById(providerId);
    if (kind === 'text') return { ok: true, reason: '' };
    if (kind === 'image') {
      if (supportsVision(providerId, model)) return { ok: true, reason: '' };
      return { ok: false, reason: 'الموديل المختار (' + (model || prov.name) +
        ') مش بيشوف صور — اختار موديل رؤية (Vision) أو بدّل لـGemini، أو شيل الصورة.' };
    }
    if (kind === 'pdf') {
      if (providerId === 'gemini') return { ok: true, reason: '' };
      return { ok: false, reason: 'ملفات PDF بتتبعت لـGemini بس — بدّل لـGemini أو شيل الملف.' };
    }
    if (kind === 'video') {
      if (providerId === 'gemini') return { ok: true, reason: '' };
      return { ok: false, reason: 'مقاطع الفيديو بتتبعت لـGemini بس (لحد 15MB وبياخد وقت في المعالجة) — ' +
        prov.name + ' مش بيستقبل فيديو هنا. بدّل لـGemini أو شيل الفيديو.' };
    }
    if (kind === 'audio') {
      // Audio is transcribed with Gemini first, then any provider answers text.
      return { ok: true, reason: '' };
    }
    return { ok: false, reason: 'نوع مرفق مش مدعوم.' };
  }

  function attachmentPlaceholder(att) {
    if (!att) return '';
    var names = { image: 'صورة مرفقة', video: 'فيديو مرفق', text: 'ملف مرفق',
                  pdf: 'PDF مرفق', audio: 'صوت مرفق' };
    return '[' + (names[att.kind] || 'مرفق') + ': ' + (att.name || 'ملف') + ']';
  }

  function defaultAttachmentText(kind, language) {
    if (language === 'en') {
      return kind === 'video' ? 'Describe this video' : kind === 'image' ? 'Describe this image'
        : 'Read this file and summarize it';
    }
    return kind === 'video' ? 'صف الفيديو ده' : kind === 'image' ? 'صف الصورة دي'
      : 'اقرأ الملف ده ولخّصه';
  }

  // Text-file content inlined into the user message (all typed providers).
  function inlineTextAttachment(text, att) {
    if (!att || att.kind !== 'text') return text;
    return text + '\n\n--- محتوى الملف المرفق (' + (att.name || 'ملف') + ') ---\n' +
      String(att.textContent || '');
  }

  // ---- typed chat bodies ----------------------------------------------------
  // history: [{role:'user'|'assistant', content:'plain text'}] — placeholders
  // only, never base64. opts: {language, attachment} where attachment is
  // {kind, name, mime, dataBase64, textContent} applied to the last user turn.
  function openAiBody(model, history, opts) {
    opts = opts || {};
    var messages = [{ role: 'system', content: systemPrompt(opts.language) }];
    var hist = history.slice(-12);
    hist.forEach(function (h, i) {
      var isLastUser = i === hist.length - 1 && h.role === 'user';
      var content = h.content;
      if (isLastUser && opts.attachment) {
        var att = opts.attachment;
        if (att.kind === 'text') content = inlineTextAttachment(content, att);
        else if (att.kind === 'image') {
          content = [
            { type: 'text', text: content },
            { type: 'image_url',
              image_url: { url: 'data:' + (normalizeImageMime(att.name, att.mime) || 'image/jpeg') +
                ';base64,' + cleanBase64(att.dataBase64) } }
          ];
        }
      }
      messages.push({ role: h.role, content: content });
    });
    return JSON.stringify({ model: model, messages: messages });
  }

  function openAiText(response) {
    var choice = response && response.choices && response.choices[0];
    var content = choice && choice.message && choice.message.content;
    if (Array.isArray(content)) {
      return content.filter(function (p) { return p && p.type === 'text'; })
        .map(function (p) { return p.text; }).join('\n').trim();
    }
    return String(content || '').trim();
  }

  // Gemini REST generateContent body (typed + vision + pdf/video/audio inline).
  function geminiBody(history, opts) {
    opts = opts || {};
    var hist = history.slice(-12);
    var contents = hist.map(function (h, i) {
      var isLastUser = i === hist.length - 1 && h.role === 'user';
      var text = h.content;
      var parts = [];
      if (isLastUser && opts.attachment) {
        var att = opts.attachment;
        if (att.kind === 'text') text = inlineTextAttachment(text, att);
        else if (att.dataBase64) {
          parts.push({ inlineData: {
            mimeType: att.kind === 'image'
              ? (normalizeImageMime(att.name, att.mime) || 'image/jpeg')
              : (att.mime || 'application/octet-stream'),
            data: cleanBase64(att.dataBase64) } });
        }
      }
      parts.push({ text: text });
      return { role: h.role === 'assistant' ? 'model' : 'user', parts: parts };
    });
    return JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt(opts.language) }] },
      contents: contents
    });
  }

  function geminiText(response) {
    var cand = response && response.candidates && response.candidates[0];
    var parts = (cand && cand.content && cand.content.parts) || [];
    return parts.filter(function (p) { return p && p.text; })
      .map(function (p) { return p.text; }).join('\n').trim();
  }

  // Dictation / audio-file transcription via Gemini generateContent.
  function transcriptionBody(mime, dataBase64, language) {
    var prompt = language === 'en'
      ? 'Transcribe this audio exactly as spoken, in its original language. Output only the transcript text, nothing else.'
      : 'فرّغ الصوت ده نصياً بالحرف زي ما اتقال وبلغته الأصلية. اكتب النص المفرّغ بس من غير أي شرح.';
    return JSON.stringify({
      contents: [{ role: 'user', parts: [
        { inlineData: { mimeType: mime || 'audio/wav', data: dataBase64 } },
        { text: prompt }
      ] }]
    });
  }

  var api = {
    LIVE_MODELS: LIVE_MODELS,
    liveUrl: liveUrl,
    modelsUrl: modelsUrl,
    wsCloseAr: wsCloseAr,
    parseWsData: parseWsData,
    systemPrompt: systemPrompt,
    setupMessage: setupMessage,
    audioChunkMessage: audioChunkMessage,
    textTurnMessage: textTurnMessage,
    downsampleTo16k: downsampleTo16k,
    floatToPcm16Base64: floatToPcm16Base64,
    pcm16Base64ToFloat32: pcm16Base64ToFloat32,
    bytesToBase64: bytesToBase64,
    base64ToBytes: base64ToBytes,
    levelOf: levelOf,
    batchSizeFor: batchSizeFor,
    LIVE_CHUNK_MS: LIVE_CHUNK_MS,
    PLAYBACK_LEAD_MS: PLAYBACK_LEAD_MS,
    TTS_FALLBACK_MODELS: TTS_FALLBACK_MODELS,
    ttsModelsFrom: ttsModelsFrom,
    splitSentences: splitSentences, processTtsSamples: processTtsSamples, diagText: diagText,
    TTS_JOIN_GAP_MS: TTS_JOIN_GAP_MS, TTS_FADE_MS: TTS_FADE_MS, ttsBody: ttsBody,
    geminiAudioFrom: geminiAudioFrom,
    createPcmBatcher: createPcmBatcher,
    pcmChunksToWavBase64: pcmChunksToWavBase64,
    liveModelsFrom: liveModelsFrom,
    geminiTypedModelsFrom: geminiTypedModelsFrom,
    GEMINI_TYPED_DEFAULT: GEMINI_TYPED_DEFAULT,
    GEMINI_OLD_TYPED_DEFAULT: GEMINI_OLD_TYPED_DEFAULT,
    GEMINI_TYPED_FALLBACKS: GEMINI_TYPED_FALLBACKS,
    isGeminiTypedModel: isGeminiTypedModel,
    geminiTypedModelRank: geminiTypedModelRank,
    rankGeminiTypedModels: rankGeminiTypedModels,
    pickGeminiTypedModel: pickGeminiTypedModel,
    geminiTypedFallbackChain: geminiTypedFallbackChain,
    isModelUnavailableError: isModelUnavailableError,
    modelDescAr: modelDescAr,
    PROVIDERS: PROVIDERS,
    REMOVED_PROVIDER_IDS: REMOVED_PROVIDER_IDS,
    MODE_LIVE: MODE_LIVE,
    MODE_TYPED: MODE_TYPED,
    providerById: providerById,
    isKnownProvider: isKnownProvider,
    resolveProviderId: resolveProviderId,
    modeLabelOf: modeLabelOf,
    providerStatusLabel: providerStatusLabel,
    chatUrl: chatUrl,
    providerModelsUrl: providerModelsUrl,
    ALLOWED_HOSTS: ALLOWED_HOSTS,
    isAllowedUrl: isAllowedUrl,
    KEY_URL_HOSTS: KEY_URL_HOSTS,
    isAllowedKeyUrl: isAllowedKeyUrl,
    modelsFromResponse: modelsFromResponse,
    isQuotaFailure: isQuotaFailure,
    providerErrorMessage: providerErrorMessage,
    classifyError: classifyError,
    formatProviderError: formatProviderError,
    emptyReplyError: emptyReplyError,
    autoSwitchOrder: autoSwitchOrder,
    IMAGE_MAX_BYTES: IMAGE_MAX_BYTES,
    VIDEO_MAX_BYTES: VIDEO_MAX_BYTES,
    TEXT_MAX_BYTES: TEXT_MAX_BYTES,
    PDF_MAX_BYTES: PDF_MAX_BYTES,
    AUDIO_MAX_BYTES: AUDIO_MAX_BYTES,
    attachmentKindOf: attachmentKindOf,
    validateAttachment: validateAttachment,
    supportsVision: supportsVision,
    normalizeImageMime: normalizeImageMime,
    cleanBase64: cleanBase64,
    visionModelFor: visionModelFor,
    supportsAttachment: supportsAttachment,
    attachmentPlaceholder: attachmentPlaceholder,
    defaultAttachmentText: defaultAttachmentText,
    inlineTextAttachment: inlineTextAttachment,
    openAiBody: openAiBody,
    openAiText: openAiText,
    geminiBody: geminiBody,
    geminiText: geminiText,
    transcriptionBody: transcriptionBody
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NoniProtocol = api;
})(typeof window !== 'undefined' ? window : globalThis);
