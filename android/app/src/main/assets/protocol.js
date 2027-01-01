// Pure protocol helpers for Noni Live 0.1.7 (Gemini Live + Claude + OpenAI-compatible providers).
// Shared by the Android WebView UI and node tests. No execution tools, chat only.
(function (global) {
  'use strict';

  // Same fallback order as the working desktop app, plus current Live models.
  // The list discovered from the user's own key is tried before these.
  var LIVE_MODELS = [
    'gemini-2.5-flash-native-audio-latest',
    'gemini-3.8-live',
    'gemini-3.1-flash-live-preview',
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-2.5-flash-preview-native-audio-dialog'
  ];

  // Desktop lists models with pageSize=200 and x-goog-api-key header.
  // Android used the default page size, so Live models fell off page 1.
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

  // Gemini Live sends binary frames; desktop sets binaryType='arraybuffer'
  // and decodes. Android parsed ev.data as text, so setupComplete (Blob)
  // was silently dropped and every model looked unavailable.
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

  function setupMessage(model, voice, language) {
    var arabic = language !== 'en';
    return {
      setup: {
        model: 'models/' + String(model || LIVE_MODELS[0]).replace(/^models\//, ''),
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Aoede' } } }
        },
        systemInstruction: {
          parts: [{
            text: arabic
              ? 'انت نوني، مساعدة صوتية ودودة. اتكلمي بالعربي المصري البسيط، ردود قصيرة وواضحة. دي دردشة بس، ما تنفذيش أوامر على الجهاز.'
              : 'You are Noni, a friendly voice assistant. Keep replies short and clear. Chat only; never claim to run device commands.'
          }]
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {}
      }
    };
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
    var bin = '';
    for (var k = 0; k < bytes.length; k += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 8192));
    }
    return btoa(bin);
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

  function levelOf(float32) {
    var peak = 0;
    for (var i = 0; i < float32.length; i++) peak = Math.max(peak, Math.abs(float32[i]));
    return Math.min(1, peak);
  }

  function liveModelsFrom(listResponse) {
    var models = Array.isArray(listResponse) ? listResponse
      : ((listResponse && listResponse.models) || []);
    var found = [];
    models.forEach(function (m) {
      var name = String(m.name || '').replace(/^models\//, '');
      var methods = m.supportedGenerationMethods || [];
      var isLive = /live|native-audio/.test(name) ||
        methods.indexOf('bidiGenerateContent') !== -1;
      // Translation / transcription / TTS models cannot hold a chat.
      if (!isLive || /translate|transcribe|tts|robotics/.test(name)) return;
      if (found.indexOf(name) === -1) found.push(name);
    });
    // Preferred known models first, in fallback order; rest as listed.
    return found.sort(function (a, b) {
      var ia = LIVE_MODELS.indexOf(a), ib = LIVE_MODELS.indexOf(b);
      if (ia === -1) ia = 999; if (ib === -1) ib = 999;
      return ia - ib;
    });
  }

  function claudeBody(model, history) {
    return JSON.stringify({
      model: model || 'claude-sonnet-4-5',
      max_tokens: 1024,
      system: 'انت نوني، مساعدة ودودة. ردي بالعربي المصري البسيط وباختصار. دردشة بس من غير تنفيذ أوامر.',
      messages: history.slice(-12)
    });
  }

  function claudeText(response) {
    var parts = (response && response.content) || [];
    return parts.filter(function (p) { return p.type === 'text'; })
      .map(function (p) { return p.text; }).join('\n').trim();
  }

  function openAiBody(model, history) {
    return JSON.stringify({
      model: model,
      messages: [{ role: 'system', content: 'انت نوني، مساعدة ودودة. ردي بالعربي المصري البسيط وباختصار.' }]
        .concat(history.slice(-12))
    });
  }

  function openAiText(response) {
    var choice = response && response.choices && response.choices[0];
    return (choice && choice.message && choice.message.content || '').trim();
  }


  // ---- 0.1.7 provider registry (DuckDuckGo-style picker) ------------------
  // kind: live = Gemini realtime voice; claude = Anthropic Messages API;
  // openai = OpenAI-compatible /chat/completions + /models (Bearer key).
  // Manual switching only by default; autoSwitch is OFF unless user turns it on.
  var PROVIDERS = [
    { id:'gemini', name:'Gemini Live', kind:'live', desc:'صوت فوري — تكلم وترد عليك بصوتها على طول',
      baseUrl:'https://generativelanguage.googleapis.com/v1beta',
      keyUrl:'https://aistudio.google.com/apikey', defaultModel:LIVE_MODELS[0] },
    { id:'claude', name:'Claude', kind:'claude', desc:'رد مكتوب ذكي ويتقال بصوت الموبايل',
      baseUrl:'https://api.anthropic.com/v1',
      keyUrl:'https://console.anthropic.com/settings/keys', defaultModel:'claude-sonnet-4-5' },
    { id:'openai', name:'OpenAI', kind:'openai', desc:'GPT — رد مكتوب ويتقال بصوت الموبايل',
      baseUrl:'https://api.openai.com/v1',
      keyUrl:'https://platform.openai.com/api-keys', defaultModel:'' },
    { id:'groq', name:'Groq', kind:'openai', desc:'سريع جداً وموديلات مجانية زي GPT-OSS وQwen',
      baseUrl:'https://api.groq.com/openai/v1',
      keyUrl:'https://console.groq.com/keys', defaultModel:'openai/gpt-oss-120b' },
    { id:'openrouter', name:'OpenRouter', kind:'openai', desc:'موديلات مجانية كتير (:free) من مكان واحد',
      baseUrl:'https://openrouter.ai/api/v1',
      keyUrl:'https://openrouter.ai/keys', defaultModel:'openrouter/free' },
    { id:'deepseek', name:'DeepSeek', kind:'openai', desc:'قوي ورخيص — بس الـAPI مدفوع غالباً بعد رصيد تجريبي',
      baseUrl:'https://api.deepseek.com',
      keyUrl:'https://platform.deepseek.com/api_keys', defaultModel:'deepseek-chat',
      warn:'تنبيه: DeepSeek API مدفوع غالباً بعد الرصيد التجريبي، مش مجاني دائم.' },
    { id:'mistral', name:'Mistral', kind:'openai', desc:'موديلات أوروبية سريعة، وفيها حد مجاني',
      baseUrl:'https://api.mistral.ai/v1',
      keyUrl:'https://console.mistral.ai/api-keys', defaultModel:'mistral-small-latest' },
    { id:'cerebras', name:'Cerebras', kind:'openai', desc:'سرعة عالية جداً — Llama وQwen وGPT-OSS',
      baseUrl:'https://api.cerebras.ai/v1',
      keyUrl:'https://cloud.cerebras.ai/', defaultModel:'llama-3.3-70b' },
    { id:'nvidia', name:'NVIDIA', kind:'openai', desc:'Llama وQwen وMistral بحد مجاني من NVIDIA',
      baseUrl:'https://integrate.api.nvidia.com/v1',
      keyUrl:'https://build.nvidia.com/', defaultModel:'meta/llama-3.3-70b-instruct' },
    { id:'github', name:'GitHub Models', kind:'openai', desc:'موديلات بمفتاح GitHub — ممكن تكون الخدمة اتقفلت',
      baseUrl:'https://models.github.ai/inference',
      keyUrl:'https://github.com/settings/personal-access-tokens', defaultModel:'openai/gpt-4o-mini',
      warn:'تنبيه: تقارير بتقول GitHub Models اتقفلت 30 يوليو 2026 — اختبار الاتصال هيبين الحقيقة.' },
    { id:'qwen', name:'Qwen', kind:'openai', desc:'موديلات Qwen من Alibaba، فيها حصة مجانية',
      baseUrl:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      keyUrl:'https://bailian.console.alibabacloud.com/', defaultModel:'qwen-plus',
      warn:'المفتاح مرتبط بمنطقة سنغافورة (العنوان الدولي) عشان الحصة المجانية.' }
  ];
  function providerById(id) {
    for (var i=0;i<PROVIDERS.length;i++) if (PROVIDERS[i].id===id) return PROVIDERS[i];
    return PROVIDERS[0];
  }
  function trimSlash(u){ return String(u||'').replace(/\/+$/,''); }
  function chatUrl(provider, baseOverride) {
    var base = trimSlash(baseOverride || provider.baseUrl);
    if (provider.kind==='claude') return base + '/messages';
    return base + '/chat/completions';
  }
  function providerModelsUrl(provider, baseOverride) {
    if (provider.id==='github') return 'https://models.github.ai/catalog/models';
    var base = trimSlash(baseOverride || provider.baseUrl);
    return base + '/models';
  }
  // Hosts the native bridge may call (https only). Keep in sync with MainActivity.
  var ALLOWED_HOSTS = ['generativelanguage.googleapis.com','api.anthropic.com','api.openai.com',
    'api.groq.com','openrouter.ai','api.deepseek.com','api.mistral.ai','api.cerebras.ai',
    'integrate.api.nvidia.com','models.github.ai','dashscope-intl.aliyuncs.com'];
  function isAllowedUrl(url) {
    try {
      var u = new URL(String(url));
      return u.protocol==='https:' && ALLOWED_HOSTS.indexOf(u.hostname)!==-1;
    } catch(e){ return false; }
  }
  // Parse an OpenAI-compatible /models (or Claude / GitHub catalog) response.
  function modelsFromResponse(provider, data) {
    var list = Array.isArray(data) ? data : ((data && data.data) || []);
    var out = [];
    list.forEach(function(m){
      var id = typeof m==='string' ? m : (m && (m.id || m.name));
      if (!id) return;
      id = String(id);
      if (provider && provider.id==='openrouter' && !(/:free$/.test(id) || id==='openrouter/free')) return;
      if (out.indexOf(id)===-1) out.push(id);
    });
    return out.sort();
  }
  function isQuotaFailure(status, body) {
    return status===429 || /quota|rate.?limit|insufficient|credit|balance|RESOURCE_EXHAUSTED/i.test(String(body||''));
  }
  // Order to try when auto-switch is ON: providers after current (wrapping),
  // only those with a saved key. Text providers only for typed chat fallback
  // is decided by caller via kinds filter.
  function autoSwitchOrder(currentId, hasKey, kinds) {
    var idx = 0;
    PROVIDERS.forEach(function(p,i){ if(p.id===currentId) idx=i; });
    var out=[];
    for (var n=1;n<=PROVIDERS.length;n++){
      var p=PROVIDERS[(idx+n)%PROVIDERS.length];
      if (p.id===currentId) continue;
      if (kinds && kinds.indexOf(p.kind)===-1) continue;
      if (hasKey && !hasKey(p.id)) continue;
      out.push(p.id);
    }
    return out;
  }

  var api = {
    LIVE_MODELS: LIVE_MODELS,
    liveUrl: liveUrl,
    modelsUrl: modelsUrl,
    wsCloseAr: wsCloseAr,
    parseWsData: parseWsData,
    setupMessage: setupMessage,
    audioChunkMessage: audioChunkMessage,
    textTurnMessage: textTurnMessage,
    downsampleTo16k: downsampleTo16k,
    floatToPcm16Base64: floatToPcm16Base64,
    pcm16Base64ToFloat32: pcm16Base64ToFloat32,
    levelOf: levelOf,
    liveModelsFrom: liveModelsFrom,
    claudeBody: claudeBody,
    claudeText: claudeText,
    openAiBody: openAiBody,
    openAiText: openAiText,
    PROVIDERS: PROVIDERS,
    providerById: providerById,
    chatUrl: chatUrl,
    providerModelsUrl: providerModelsUrl,
    ALLOWED_HOSTS: ALLOWED_HOSTS,
    isAllowedUrl: isAllowedUrl,
    modelsFromResponse: modelsFromResponse,
    isQuotaFailure: isQuotaFailure,
    autoSwitchOrder: autoSwitchOrder
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NoniProtocol = api;
})(typeof window !== 'undefined' ? window : globalThis);
