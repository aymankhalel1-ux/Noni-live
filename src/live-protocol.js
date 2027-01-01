'use strict';
/* دوال نقية لبروتوكول Gemini Live — قابلة للاختبار بدون واجهة */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LiveProtocol = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MODELS = [
    'gemini-2.5-flash-native-audio-latest',
    'gemini-3.1-flash-live-preview',
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-2.5-flash-preview-native-audio-dialog',
    'gemini-2.0-flash-live-001'
  ];
  const CLAUDE_MODELS = ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-5'];
  const VOICES = ['Aoede', 'Kore', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus'];

  /* سجل المزودين: مصدر واحد للواجهة والعملية الرئيسية والاختبارات.
     kind: live = صوت فوري، anthropic = واجهة Claude، openai = متوافق مع OpenAI.
     التبديل يدوي افتراضياً؛ التبديل التلقائي اختيار يقفله المستخدم بنفسه. */
  const PROVIDERS = [
    { id: 'gemini', name: 'Gemini Live', kind: 'live', baseUrl: 'https://generativelanguage.googleapis.com',
      keyUrl: 'https://aistudio.google.com/apikey', defaultModels: MODELS,
      desc: 'صوت فوري + كتابة — المحادثة الصوتية الحية' },
    { id: 'claude', name: 'Claude', kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1',
      keyUrl: 'https://console.anthropic.com/settings/keys', defaultModels: CLAUDE_MODELS,
      desc: 'كتابة قوية في الفهم والتحليل، والرد بصوت الجهاز' },
    { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1',
      keyUrl: 'https://platform.openai.com/api-keys', defaultModels: [],
      desc: 'موديلات OpenAI للكتابة، والرد بصوت الجهاز' },
    { id: 'groq', name: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1',
      keyUrl: 'https://console.groq.com/keys',
      defaultModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
      desc: 'سرعة عالية وحد مجاني — GPT-OSS وQwen' },
    { id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
      keyUrl: 'https://openrouter.ai/settings/keys', defaultModels: ['openrouter/free'],
      desc: 'موديلات كتير من مكان واحد، منها المجاني ‎:free' },
    { id: 'deepseek', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com',
      keyUrl: 'https://platform.deepseek.com/api_keys',
      defaultModels: ['deepseek-chat', 'deepseek-reasoner'],
      desc: 'قوي في التفكير والبرمجة',
      warn: 'تنبيه: الـAPI مدفوع غالباً بعد الرصيد التجريبي، مش مجاني دائماً.' },
    { id: 'mistral', name: 'Mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1',
      keyUrl: 'https://console.mistral.ai/api-keys',
      defaultModels: ['mistral-small-latest', 'mistral-medium-latest', 'mistral-large-latest'],
      desc: 'موديلات أوروبية سريعة للكتابة' },
    { id: 'cerebras', name: 'Cerebras', kind: 'openai', baseUrl: 'https://api.cerebras.ai/v1',
      keyUrl: 'https://cloud.cerebras.ai', defaultModels: [],
      desc: 'سرعة رد عالية جداً — Llama وQwen وGPT-OSS' },
    { id: 'nvidia', name: 'NVIDIA', kind: 'openai', baseUrl: 'https://integrate.api.nvidia.com/v1',
      keyUrl: 'https://build.nvidia.com', defaultModels: ['meta/llama-3.3-70b-instruct'],
      desc: 'موديلات Llama وQwen وMistral بحد مجاني' },
    { id: 'github', name: 'GitHub Models', kind: 'openai', baseUrl: 'https://models.github.ai/inference',
      modelsPath: '/catalog/models', modelsBaseUrl: 'https://models.github.ai',
      keyUrl: 'https://github.com/settings/tokens', defaultModels: [],
      desc: 'موديلات عبر حساب GitHub بمفتاح شخصي',
      warn: 'تنبيه: تقارير حديثة بتقول الخدمة اتقفلت في يوليو 2026 — اختبر الاتصال عشان تعرف الحقيقة.' },
    { id: 'qwen', name: 'Qwen', kind: 'openai', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      keyUrl: 'https://modelstudio.console.alibabacloud.com',
      defaultModels: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
      desc: 'موديلات Qwen من Alibaba — المفتاح مرتبط بمنطقة سنغافورة' }
  ];
  function providerById(id) { return PROVIDERS.find((p) => p.id === id) || null; }

  /* ترتيب محاولات التبديل التلقائي: المختار الأول، وبعده باقي المزودين
     اللي عندهم مفتاح وموديل (من غير Gemini الصوتي) بترتيب القائمة. */
  function autoSwitchOrder(currentId, hasKeys, modelOf) {
    const ids = PROVIDERS.map((p) => p.id);
    const start = Math.max(0, ids.indexOf(currentId));
    const rotated = [...ids.slice(start), ...ids.slice(0, start)];
    return rotated.filter((id) => id !== 'gemini' && hasKeys && hasKeys[id] && modelOf(id));
  }

  /* قائمة الموديلات من رد أي مزود: {data:[{id}]} أو مصفوفة مباشرة (GitHub) */
  function modelsFromResponse(data) {
    const list = Array.isArray(data) ? data : ((data && data.data) || []);
    return [...new Set(list.map((m) => (typeof m === 'string' ? m : m && m.id)).filter(Boolean))];
  }
  /* OpenRouter: المجاني الأول، ولو فيه :free نعرض المجاني بس عشان القائمة ما تغرقش */
  function preferFreeModels(providerId, models) {
    const list = [...new Set(models || [])];
    if (providerId !== 'openrouter') return list;
    const free = list.filter((m) => m === 'openrouter/free' || m.endsWith(':free'));
    return free.length ? free : list;
  }

  function systemInstruction(language) {
    return language === 'en'
      ? 'You are Noni, a warm friendly voice assistant. Speak English, keep replies short and natural. You only chat; you cannot control the computer or execute commands, so say that plainly if asked.'
      : 'انت نوني، مساعدة صوتية ودودة. اتكلمي بالعربي المصري البسيط، وخلي ردودك قصيرة وطبيعية. انت للدردشة بس، ما تقدريش تتحكمي في الكمبيوتر ولا تنفذي أوامر، وقولي ده بوضوح لو اتطلب منك.';
  }

  function buildSetup({ model, voice, language }) {
    return {
      setup: {
        model: 'models/' + model,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Aoede' } }
          }
        },
        systemInstruction: { parts: [{ text: systemInstruction(language) }] },
        inputAudioTranscription: {},
        outputAudioTranscription: {}
      }
    };
  }

  function buildAudioChunk(base64Pcm) {
    return { realtimeInput: { audio: { data: base64Pcm, mimeType: 'audio/pcm;rate=16000' } } };
  }

  function buildTextTurn(text) {
    return {
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: String(text) }] }],
        turnComplete: true
      }
    };
  }

  /* تحويل عينات Float32 (-1..1) إلى PCM16 little-endian */
  function floatToPcm16(float32) {
    const out = new Int16Array(float32.length);
    for (let i = 0; i < float32.length; i++) {
      const s = Math.max(-1, Math.min(1, float32[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }

  function pcm16ToFloat(int16) {
    const out = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) out[i] = int16[i] / 0x8000;
    return out;
  }

  /* تخفيض معدل العينات بمتوسط بسيط (يكفي للكلام) */
  function downsample(float32, fromRate, toRate) {
    if (fromRate === toRate) return float32;
    const ratio = fromRate / toRate;
    const len = Math.floor(float32.length / ratio);
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(float32.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = start; j < end; j++) sum += float32[j];
      out[i] = sum / Math.max(1, end - start);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* مستوى الصوت 0..1 من عينات Float32 */
  function levelOf(float32) {
    if (!float32.length) return 0;
    let sum = 0;
    for (let i = 0; i < float32.length; i++) sum += float32[i] * float32[i];
    return Math.min(1, Math.sqrt(sum / float32.length) * 4);
  }

  /* سلسلة بدائل الميك: exact ثم ideal ثم الافتراضي، من غير قيد sampleRate */
  function micAttempts(micId) {
    const list = [
      { audio: { echoCancellation: true, noiseSuppression: true,
                 ...(micId ? { deviceId: { exact: micId } } : {}) } },
      { audio: micId ? { deviceId: { ideal: micId } } : true },
      { audio: true }
    ];
    const seen = new Set();
    return list.filter((c) => { const k = JSON.stringify(c); if (seen.has(k)) return false; seen.add(k); return true; });
  }

  function micErrorAr(err) {
    const name = (err && err.name) || '';
    const msg = (err && err.message) || String(err || '');
    const map = {
      NotAllowedError: 'الوصول للميكروفون مرفوض — اسمح للبرنامج من إعدادات الخصوصية في ويندوز',
      NotFoundError: 'مش لاقية ميكروفون — اتأكد إنه موصل ومختار صح',
      NotReadableError: 'الميكروفون مشغول أو مقفول من برنامج تاني — اقفل أي برنامج بيستخدمه وجرب تاني',
      OverconstrainedError: 'الميكروفون المختار مش متاح دلوقتي — اختار الافتراضي من الإعدادات',
      AbortError: 'فتح الميكروفون اتلغى — جرب تاني',
      SecurityError: 'الوصول للميكروفون محظور أمنياً'
    };
    return (map[name] || 'مش قادرة أوصل للميكروفون') + (name || msg ? ' (' + [name, msg].filter(Boolean).join(': ') + ')' : '');
  }

  function buildClaudeRequest({ model, language, messages }) {
    return { model, max_tokens: 1024, system: systemInstruction(language),
             messages: (messages || []).map((m) => ({ role: m.role, content: String(m.content) })) };
  }
  function buildOpenAIRequest({ model, language, messages }) {
    return { model, messages: [{ role: 'system', content: systemInstruction(language) },
             ...(messages || []).map((m) => ({ role: m.role, content: String(m.content) }))] };
  }
  function extractClaudeText(data) {
    return ((data && data.content) || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  }
  function extractOpenAIText(data) {
    const c = data && data.choices && data.choices[0];
    return ((c && c.message && c.message.content) || '').trim();
  }
  /* موديلات Live من قائمة الموديلات المتاحة للمفتاح */
  function liveModelsFrom(models) {
    return (models || []).filter((m) => {
      const name = (m.name || '').replace('models/', '');
      const methods = m.supportedGenerationMethods || [];
      return /live|native-audio/.test(name) || methods.includes('bidiGenerateContent');
    }).map((m) => (m.name || '').replace('models/', ''));
  }

  return { MODELS, CLAUDE_MODELS, VOICES, PROVIDERS, providerById, autoSwitchOrder,
           modelsFromResponse, preferFreeModels,
           systemInstruction, buildSetup, buildAudioChunk, buildTextTurn,
           floatToPcm16, pcm16ToFloat, downsample, bytesToBase64, base64ToBytes, levelOf,
           micAttempts, micErrorAr, buildClaudeRequest, buildOpenAIRequest,
           extractClaudeText, extractOpenAIText, liveModelsFrom };
});
