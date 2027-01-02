'use strict';
/* المصدر الواحد لبروتوكول نوني لايف (سطح المكتب والموبايل):
   المزودون، الموديلات، التسميات الصادقة، الرؤية، المرفقات، الأخطاء،
   ترتيب التبديل التلقائي، وفحص روابط الخدمة. دوال نقية قابلة للاختبار. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SharedProtocol = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MODELS = [
    'gemini-4-live', 'gemini-live-1', 'gemini-3.8-live',
    'gemini-3.1-flash-live-preview',
    'gemini-2.5-flash-native-audio-latest',
    'gemini-2.5-flash-native-audio-preview-12-2025',
    'gemini-2.5-flash-preview-native-audio-dialog'
  ];
  const GEMINI_TYPED_MODEL = 'gemini-3.5-flash-lite';
  const GEMINI_TYPED_FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash',
    'gemini-3.1-flash-lite', 'gemini-3-flash', 'gemini-2.5-flash-lite'];
  const VOICES = ['Aoede', 'Kore', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus'];

  const LIVE_LABEL = '🎙 صوت فوري Live';
  const TYPED_LABEL = '✍ كتابة + صوت الجهاز';

  /* القائمة النهائية: مزودون يشتغلوا بمفتاح مجاني بس.
     kind: live = صوت فوري + كتابة REST (Gemini)، compatible = متوافق مع واجهة المحادثة الشائعة.
     vision: المزود يقدر يستقبل صور بموديل مناسب (البوابة بالموديل تحت). */
  const PROVIDERS = [
    { id: 'gemini', name: 'Gemini Live', kind: 'live', baseUrl: 'https://generativelanguage.googleapis.com',
      keyUrl: 'https://aistudio.google.com/apikey', defaultModels: MODELS,
      typedDefaultModel: GEMINI_TYPED_MODEL, vision: true, pdf: true, video: true,
      modeLabel: LIVE_LABEL + ' + ✍ كتابة وصور وفيديو',
      desc: 'الصوت الفوري الحقيقي، وكمان كتابة وصور وفيديو وPDF بنفس المفتاح' },
    { id: 'groq', name: 'Groq', kind: 'compatible', baseUrl: 'https://api.groq.com/openai/v1',
      keyUrl: 'https://console.groq.com/keys',
      defaultModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b',
        'meta-llama/llama-4-scout-17b-16e-instruct'],
      vision: true, modeLabel: TYPED_LABEL,
      desc: 'سرعة عالية وحد مجاني — والصور بموديل Llama 4 Scout' },
    { id: 'openrouter', name: 'OpenRouter', kind: 'compatible', baseUrl: 'https://openrouter.ai/api/v1',
      keyUrl: 'https://openrouter.ai/settings/keys',
      defaultModels: ['openrouter/free', 'qwen/qwen2.5-vl-72b-instruct:free'],
      vision: true, modeLabel: TYPED_LABEL,
      desc: 'موديلات مجانية :free — والصور بموديل رؤية مجاني زي Qwen VL' },
    { id: 'mistral', name: 'Mistral', kind: 'compatible', baseUrl: 'https://api.mistral.ai/v1',
      keyUrl: 'https://console.mistral.ai/api-keys',
      defaultModels: ['mistral-small-latest', 'pixtral-12b-2409',
        'mistral-medium-latest', 'mistral-large-latest'],
      vision: true, modeLabel: TYPED_LABEL,
      desc: 'موديلات أوروبية سريعة — والصور بموديل Pixtral' },
    { id: 'cerebras', name: 'Cerebras', kind: 'compatible', baseUrl: 'https://api.cerebras.ai/v1',
      keyUrl: 'https://cloud.cerebras.ai',
      defaultModels: ['llama-3.3-70b', 'qwen-3-32b', 'gpt-oss-120b', 'llama3.1-8b'],
      vision: false, modeLabel: TYPED_LABEL,
      desc: 'سرعة رد عالية جداً للكتابة — من غير صور' },
    { id: 'nvidia', name: 'NVIDIA', kind: 'compatible', baseUrl: 'https://integrate.api.nvidia.com/v1',
      keyUrl: 'https://build.nvidia.com',
      defaultModels: ['meta/llama-3.3-70b-instruct', 'meta/llama-3.2-90b-vision-instruct'],
      vision: true, modeLabel: TYPED_LABEL,
      desc: 'موديلات بحد مجاني — والصور بموديل Vision' },
    { id: 'qwen', name: 'Qwen', kind: 'compatible', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      keyUrl: 'https://modelstudio.console.alibabacloud.com',
      defaultModels: ['qwen-plus', 'qwen-vl-plus', 'qwen-turbo', 'qwen-max'],
      vision: true, modeLabel: TYPED_LABEL,
      desc: 'موديلات Qwen من Alibaba — والصور بموديل Qwen VL' }
  ];
  function providerById(id) { return PROVIDERS.find((p) => p.id === id) || null; }
  /* اختيار محفوظ لمزود اتشال (أو غلط) يرجع Gemini */
  function resolveProviderId(id) { return providerById(id) ? id : 'gemini'; }

  /* حالة المزود المعروضة: بعد اختبار حقيقي بس تتقال «شغال» */
  function providerStatusText(status, hasKey) {
    if (!hasKey) return 'مفيش مفتاح';
    if (!status || !status.state) return 'لم يُختبر';
    if (status.state === 'ok') return '✅ شغال';
    return '❌ ' + (status.reason || 'فشل الاختبار');
  }

  /* ترتيب التبديل التلقائي (مقفول افتراضياً في الواجهة): المختار الأول،
     وبعده باقي المزودين اللي عندهم مفتاح وموديل. Gemini داخل لأنه
     بيرد كتابة بـREST كمان، مش صوت بس. */
  function autoSwitchOrder(currentId, hasKeys, modelOf) {
    const ids = PROVIDERS.map((p) => p.id);
    const start = Math.max(0, ids.indexOf(currentId));
    const rotated = [...ids.slice(start), ...ids.slice(0, start)];
    return rotated.filter((id) => hasKeys && hasKeys[id] && modelOf(id));
  }

  function modelsFromResponse(data) {
    const list = Array.isArray(data) ? data : ((data && data.data) || []);
    return [...new Set(list.map((m) => (typeof m === 'string' ? m : m && m.id)).filter(Boolean))];
  }
  /* OpenRouter: المجاني الأول، ولو فيه :free نعرض المجاني بس */
  function preferFreeModels(providerId, models) {
    const list = [...new Set(models || [])];
    if (providerId !== 'openrouter') return list;
    const free = list.filter((m) => m === 'openrouter/free' || m.endsWith(':free'));
    return free.length ? free : list;
  }
  function liveModelsFrom(models) {
    const names = (models || []).filter((m) => {
      const name = ((m && m.name) || '').replace('models/', '');
      const methods = (m && m.supportedGenerationMethods) || [];
      return methods.length ? methods.includes('bidiGenerateContent')
        : /live|native-audio/.test(name);
    }).map((m) => (m.name || '').replace('models/', ''));
    return [...new Set(names)].sort((a,b)=>{
      const ia=MODELS.indexOf(a), ib=MODELS.indexOf(b);
      if(ia>=0||ib>=0) return (ia<0?99:ia)-(ib<0?99:ib);
      return 0;
    });
  }

  /* موديلات كتابة Gemini من قائمة مفتاحك: generateContent بس،
     من غير Live/TTS/صور/تضمين، والأخف والأحدث الأول */
  function geminiTextScore(name) {
    const m = name.toLowerCase();
    let s = 0;
    const ver = m.match(/gemini-(\d+)\.(\d+)/);
    if (ver) s += Number(ver[1]) * 100 + Number(ver[2]) * 10;
    if (/flash-lite/.test(m)) s += 40; else if (/flash/.test(m)) s += 30;
    if (/pro/.test(m)) s -= 25;
    if (/exp|preview|thinking|image|tts|audio|live|embedding|imagen|veo|aqa/.test(m)) s -= 60;
    if (m === GEMINI_TYPED_MODEL) s += 15;
    return s;
  }
  function geminiTextModelsFrom(models) {
    const names = (models || []).map((m) => {
      if (typeof m === 'string') return { name: m.replace('models/', ''), methods: null };
      return { name: ((m && m.name) || '').replace('models/', ''),
               methods: (m && m.supportedGenerationMethods) || null };
    }).filter((x) => x.name && /^gemini-/.test(x.name)
      && !/live|native-audio|tts|embedding|imagen|veo|aqa|image-generation/.test(x.name)
      && (!x.methods || x.methods.includes('generateContent')));
    return [...new Set(names.map((x) => x.name))]
      .sort((a, b) => geminiTextScore(b) - geminiTextScore(a) || a.localeCompare(b));
  }
  function geminiTypedChain(preferred, models) {
    const pref = preferred && !/live|native-audio/.test(preferred) ? [preferred] : [];
    return [...new Set([...pref, ...geminiTextModelsFrom(models), ...GEMINI_TYPED_FALLBACKS])];
  }
  function isModelUnavailable(status, message) {
    return status === 404 || /model.*(not found|does not exist|not available|no longer available)/i.test(String(message || ''));
  }
  function modelDescAr(providerId, model) {
    const m = String(model || '').toLowerCase();
    if (providerId === 'gemini' && /live|native-audio/.test(m)) return '🎙 صوت فوري Live — كلام مباشر';
    if (providerId === 'gemini') return '✍ كتابة وصور وفيديو وPDF وإملاء';
    if (/vl|vision|scout|pixtral|multimodal|llama-4/.test(m)) return '✍ كتابة + بيشوف صور 📷';
    if (/120b|large|max|plus|70b|72b/.test(m)) return '✍ كتابة — الأقوى، ممكن يوصل لحده أسرع';
    if (/lite|mini|small|turbo|8b|20b|flash/.test(m)) return '✍ كتابة — سريع وخفيف';
    if (/:free|free/.test(m)) return '✍ كتابة — مجاني';
    return '✍ كتابة + صوت الجهاز';
  }
  function systemInstruction(language) {
    return language === 'en'
      ? 'You are Noni, a warm friendly voice assistant. Speak English, keep replies short and natural. You only chat; you cannot control the computer or execute commands, so say that plainly if asked.'
      : 'انت نوني، مساعدة صوتية ودودة. اتكلمي بالعربي المصري البسيط، وخلي ردودك قصيرة وطبيعية. انت للدردشة بس، ما تقدريش تتحكمي في الكمبيوتر ولا تنفذي أوامر، وقولي ده بوضوح لو اتطلب منك.';
  }

  /* ---------- الرؤية والمرفقات ---------- */
  const ATTACH_LIMITS = {
    image: 4 * 1024 * 1024,
    video: 15 * 1024 * 1024,
    pdf: 15 * 1024 * 1024,
    audio: 15 * 1024 * 1024,
    text: 200 * 1024
  };
  const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  const VIDEO_MIMES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/mpeg'];
  const AUDIO_MIMES = ['audio/wav', 'audio/x-wav', 'audio/mpeg', 'audio/mp3', 'audio/ogg',
    'audio/flac', 'audio/aac', 'audio/mp4', 'audio/webm', 'audio/aiff', 'audio/x-aiff'];

  /* بوابة الصور باسم الموديل + علم المزود — ما نبعتش صورة لموديل أعمى */
  function canUseVision(providerId, model) {
    const def = providerById(providerId);
    if (!def || !def.vision) return false;
    if (providerId === 'gemini') return true;
    const m = String(model || '').toLowerCase();
    if (!m) return false;
    switch (providerId) {
      case 'groq': return /llama-4|scout|vision|-vl|vl-|multimodal/.test(m);
      case 'openrouter': return /-vl|vl-|vision|gemini|llama-4|pixtral|multimodal|qwen.*vl/.test(m);
      case 'mistral': return /pixtral|vision/.test(m);
      case 'nvidia': return /vision|-vl|vl-|multimodal|llama-3\.2-(11|90)b/.test(m);
      case 'qwen': return /qwen.*vl|qvq|vision/.test(m);
      default: return false;
    }
  }
  function normalizeImageMime(name, mime) {
    const m = String(mime || '').toLowerCase().split(';')[0].trim();
    if (m === 'image/jpg' || m === 'image/pjpeg') return 'image/jpeg';
    if (IMAGE_MIMES.includes(m)) return m;
    const ext = String(name || '').toLowerCase().split('.').pop();
    return { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
             webp: 'image/webp', gif: 'image/gif' }[ext] || '';
  }
  function cleanBase64(data) {
    return String(data || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  }
  function visionModelFor(providerId, candidates) {
    const def = providerById(providerId);
    const list = [...(candidates || []), ...((def && def.defaultModels) || [])];
    return list.find((m) => m && canUseVision(providerId, m)) || '';
  }
  function visionHintAr(providerId, model) {
    const def = providerById(providerId);
    if (!def) return '';
    if (canUseVision(providerId, model)) return 'الموديل ده يقدر يشوف صور 📷';
    if (providerId === 'cerebras') return 'Cerebras للكتابة بس — الصور والفيديو والـPDF على Gemini، والصور كمان على موديلات رؤية عند باقي المزودين';
    const need = { groq: 'Llama 4 Scout', openrouter: 'موديل رؤية :free زي Qwen VL',
      mistral: 'Pixtral', nvidia: 'موديل Vision', qwen: 'Qwen VL' }[providerId];
    return 'الموديل المختار ما بيشوفش صور — اختار ' + (need || 'موديل رؤية') + ' من الإعدادات، أو بدّل لـGemini';
  }

  /* attachment: {kind:'image'|'video'|'pdf'|'text'|'audio', name, mimeType, size,
                  dataBase64?, text?} */
  function validateAttachment(providerId, model, att) {
    const def = providerById(providerId);
    if (!def) return { ok: false, reason: 'مزود مش معروف' };
    if (!att || !att.kind) return { ok: true };
    const limit = ATTACH_LIMITS[att.kind];
    if (limit && Number(att.size) > limit) {
      const mb = Math.round(limit / (1024 * 1024) * 10) / 10;
      const sizeTxt = att.kind === 'text' ? '200KB' : mb + 'MB';
      return { ok: false, reason: 'الملف كبير — الحد الأقصى ' + sizeTxt + ' للنوع ده' };
    }
    if (att.kind === 'image') {
      if (att.mimeType && !IMAGE_MIMES.includes(att.mimeType)) {
        return { ok: false, reason: 'نوع الصورة مش مدعوم — png أو jpg أو webp أو gif بس' };
      }
      if (!canUseVision(providerId, model)) {
        return { ok: false, reason: visionHintAr(providerId, model) };
      }
    }
    if (att.kind === 'video') {
      if (att.mimeType && !VIDEO_MIMES.includes(att.mimeType)) {
        return { ok: false, reason: 'نوع الفيديو مش مدعوم — mp4 أو webm أو mov بس' };
      }
      if (providerId !== 'gemini') {
        return { ok: false, reason: 'الفيديو على Gemini بس (لحد 15MB) — بدّل الموديل لـGemini عشان تبعته' };
      }
    }
    if (att.kind === 'pdf' && providerId !== 'gemini') {
      return { ok: false, reason: 'ملفات PDF على Gemini بس — بدّل الموديل لـGemini، أو ابعت الملف كنص .txt' };
    }
    return { ok: true };
  }
  function defaultPromptFor(att, language) {
    if (!att) return '';
    if (language === 'en') {
      return { image: 'Describe this image', video: 'Describe this video',
        pdf: 'Summarize this file', text: 'Read this file and tell me the key points',
        audio: 'Here is a transcribed audio file' }[att.kind] || '';
    }
    return { image: 'صف الصورة دي', video: 'صف الفيديو ده',
      pdf: 'لخّص الملف ده', text: 'اقرأ الملف ده وقولي أهم ما فيه',
      audio: 'ده نص ملف صوتي مفرّغ، رد عليّا على أساسه' }[att.kind] || '';
  }
  /* التاريخ بيحفظ وصف بس — لا base64 ولا نص ملف كامل */
  function historyContentFor(text, att) {
    const t = String(text || '').trim();
    if (!att) return t;
    const tag = '[مرفق: ' + (att.name || att.kind) + ']';
    return t ? t + '\n' + tag : tag;
  }
  function textAttachmentBlock(att) {
    return '\n\n--- محتوى الملف المرفق (' + (att.name || 'ملف') + ') ---\n'
      + String(att.text || '') + '\n--- نهاية الملف ---';
  }

  /* ---------- بناء الطلبات ---------- */
  function lastUserIndex(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return i;
    }
    return messages.length - 1;
  }
  function buildOpenAIRequest({ model, language, messages, attachment }) {
    const msgs = (messages || []).map((m) => ({ role: m.role, content: String(m.content || '') }));
    if (attachment && msgs.length) {
      const i = lastUserIndex(msgs);
      if (attachment.kind === 'image') {
        msgs[i] = { role: 'user', content: [
          { type: 'text', text: msgs[i].content },
          { type: 'image_url', image_url: {
            url: 'data:' + (normalizeImageMime(attachment.name, attachment.mimeType) || 'image/jpeg') + ';base64,' + cleanBase64(attachment.dataBase64) } }
        ] };
      } else if (attachment.kind === 'text' || attachment.kind === 'audio') {
        msgs[i] = { role: 'user', content: msgs[i].content + textAttachmentBlock(attachment) };
      }
    }
    return { model, messages: [{ role: 'system', content: systemInstruction(language) }, ...msgs] };
  }
  /* موديل Live ما ينفعش generateContent — الكتابة على موديل كتابة بنفس المفتاح */
  function geminiTypedModel(model) {
    const m = String(model || '').trim();
    if (!m || /live|native-audio/.test(m)) return GEMINI_TYPED_MODEL;
    return m;
  }
  function buildGeminiRequest({ model, language, messages, attachment }) {
    const contents = (messages || []).map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content || '') }]
    }));
    if (attachment && contents.length) {
      const i = lastUserIndex((messages || []).map((m) => ({ role: m.role })));
      const parts = contents[i].parts;
      if (attachment.kind === 'text' || attachment.kind === 'audio') {
        parts[0] = { text: parts[0].text + textAttachmentBlock(attachment) };
      } else if (attachment.dataBase64) {
        parts.push({ inlineData: { mimeType: attachment.kind === 'image' ? (normalizeImageMime(attachment.name, attachment.mimeType) || 'image/jpeg') : attachment.mimeType, data: cleanBase64(attachment.dataBase64) } });
      }
    }
    return {
      systemInstruction: { parts: [{ text: systemInstruction(language) }] },
      contents
    };
  }
  function extractGeminiText(data) {
    const cand = data && data.candidates && data.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    return parts.map((p) => (p && p.text) || '').join('').trim();
  }
  function extractOpenAIText(data) {
    const message = data?.choices?.[0]?.message;
    const content = message?.content;
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content.map((b) => (b && (b.text || '')) || '').join('').trim();
    }
    return '';
  }

  /* ---------- أخطاء المزود: تصنيف عربي بسيط + رسالة المزود بالظبط ---------- */
  function providerErrorMessage(data) {
    if (!data) return '';
    const e = data.error;
    if (typeof e === 'string') return e;
    if (e && typeof e === 'object') {
      if (e.message) return String(e.message);
      if (e.metadata && e.metadata.raw) return String(e.metadata.raw);
      if (e.code) return String(e.code);
    }
    if (data.message) return String(data.message);
    if (data.detail) return typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
    return '';
  }
  function classifyStatusAr(status, providerMessage) {
    const msg = String(providerMessage || '').toLowerCase();
    if (status === 401 || status === 403 || /api key|invalid.*key|unauthorized|authentication/.test(msg)) {
      return 'المفتاح مش مقبول — اتأكد إنك لصقته صح وإنه مفعّل';
    }
    if (status === 404 || /model.*(not found|does not exist|not available)/.test(msg)) {
      return 'الموديل مش متاح لمفتاحك — اختار موديل تاني من القائمة بعد اختبار الاتصال';
    }
    if (status === 429 || /rate limit|quota|too many requests|resource.*exhausted/.test(msg)) {
      return 'وصلت لحد الاستخدام المجاني أو فيه زحمة — استنى شوية أو بدّل الموديل';
    }
    if (status === 400 || status === 422) {
      return 'الطلب اترفض — غالباً الموديل أو نوع المرفق مش مدعوم عند المزود ده';
    }
    if (status >= 500) return 'المزود عنده مشكلة مؤقتة — جرب بعد شوية';
    return 'المزود رد بخطأ';
  }
  function parseProviderError(status, data) {
    const raw = providerErrorMessage(data).trim();
    const truncated = raw.length > 300 ? raw.slice(0, 300) + '…' : raw;
    const ar = classifyStatusAr(status, raw);
    const display = ar + (truncated ? ' — رسالة المزود: «' + truncated + '»' : '')
      + (status ? ' (HTTP ' + status + ')' : '');
    return { status: status || 0, providerMessage: truncated, messageAr: ar, display };
  }
  function emptyReplyError() {
    return { status: 0, providerMessage: '', messageAr: 'المزود رد برد فاضي',
      display: 'المزود رد برد فاضي — جرب تاني أو بدّل الموديل' };
  }

  /* ---------- رابط خدمة مخصص: https عام بس (منع SSRF) ---------- */
  function isPrivateHost(hostname) {
    const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h) return true;
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')
      || h.endsWith('.internal') || h.endsWith('.home') || h.endsWith('.lan')) return true;
    if (h.includes(':')) { /* IPv6 */
      if (h === '::1' || h === '::') return true;
      if (/^fe[89ab]/.test(h)) return true; /* link-local fe80::/10 */
      if (/^f[cd]/.test(h)) return true; /* unique-local fc00::/7 */
      if (/^ff/.test(h)) return true; /* multicast */
      const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
      if (mapped) return isPrivateHost(mapped[1]);
      return false;
    }
    const parts = h.split('.');
    if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
      const [a, b] = parts.map(Number);
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true; /* link-local */
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true; /* CGNAT */
      if (a >= 224) return true; /* multicast/reserved */
      return false;
    }
    return false;
  }
  function cleanBaseUrl(u) {
    const raw = String(u || '').trim().replace(/\/+$/, '');
    if (!raw) throw new Error('رابط الخدمة فاضي');
    let url;
    try { url = new URL(raw); } catch { throw new Error('رابط الخدمة مش رابط صحيح'); }
    if (url.protocol !== 'https:') throw new Error('رابط الخدمة لازم يكون https');
    if (url.username || url.password) throw new Error('رابط الخدمة ما ينفعش يكون فيه اسم مستخدم أو كلمة سر');
    if (isPrivateHost(url.hostname)) {
      throw new Error('رابط الخدمة لازم يكون عنوان عام على الإنترنت — العناوين المحلية والخاصة ممنوعة');
    }
    return url.origin + url.pathname.replace(/\/+$/, '');
  }

  /* ---------- Gemini Live ---------- */
  function buildSetup({ model, voice, language, tier, resumeHandle }) {
    const setup = {
        model: 'models/' + String(model).replace(/^models\//,''),
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Aoede' } }
          }
        },
        systemInstruction: { parts: [{ text: systemInstruction(language) }] },
        inputAudioTranscription: tier==='plain' ? {} : { languageCodes: [language==='en'?'en-US':'ar-EG'] },
        outputAudioTranscription: {}
    };
    if (tier !== 'plain') {
      setup.contextWindowCompression = { triggerTokens: 20000,
        slidingWindow: { targetTokens: 10000 } };
      setup.sessionResumption = resumeHandle ? { handle: resumeHandle } : {};
    }
    return { setup };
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
  /* WAV أحادي 16-bit للإملاء الصوتي (Gemini بيقبل wav أكيد) */
  function encodeWavPcm16(float32, sampleRate) {
    const pcm = floatToPcm16(float32);
    const bytes = new Uint8Array(44 + pcm.length * 2);
    const view = new DataView(bytes.buffer);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true);
    writeStr(8, 'WAVE'); writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true);
    view.setUint16(34, 16, true); writeStr(36, 'data');
    view.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i], true);
    return bytes;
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
  function levelOf(float32) {
    if (!float32.length) return 0;
    let sum = 0;
    for (let i = 0; i < float32.length; i++) sum += float32[i] * float32[i];
    return Math.min(1, Math.sqrt(sum / float32.length) * 4);
  }
  function micAttempts(micId) {
    const list = [
      { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true,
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

  /* سرعة الصوت الفوري: قطع 32ms (31 رسالة/ثانية) بدل 100ms —
     متوسط تأخير التجميع 16ms بدل 50ms، واستهلاك معقول (مش 375/ثانية). */
  const LIVE_CHUNK_MS = 32;
  const PLAYBACK_LEAD_MS = 10;
  const TTS_FALLBACK_MODELS = ['gemini-3.1-flash-tts-preview',
    'gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];
  function ttsModelsFrom(models) {
    const names = (models || []).map((m) => String((m && m.name) || m || '').replace(/^models\//, ''))
      .filter((n) => /tts/i.test(n));
    const score = (n) => (/flash/i.test(n) ? 0 : 100) - (parseFloat((n.match(/(\d+\.\d+)/) || [0,0])[1]) * 10);
    return [...new Set(names.sort((a,b) => score(a)-score(b)).concat(TTS_FALLBACK_MODELS))];
  }

  /* إصلاح وصلات قراءة الرد (0.1.14): كل جملة بتتولد لوحدها، فبنقص
     صمت أولها وآخرها، نطبّع مستوى الصوت، ونعمل fade قصير عند الوصلة
     عشان ما نسمعش طقة ولا فجوة طويلة بين الجمل. */
  const TTS_JOIN_GAP_MS = 80;
  const TTS_FADE_MS = 8;
  function processTtsSamples(input, rate, opts) {
    const o = opts || {};
    const sr = rate || 24000;
    const src = input || new Float32Array(0);
    const threshold = o.threshold != null ? o.threshold : 0.012;
    const pad = Math.round(sr * (o.padMs != null ? o.padMs : 25) / 1000);
    let first = -1, last = -1;
    for (let i = 0; i < src.length; i++) if (Math.abs(src[i]) >= threshold) { first = i; break; }
    if (first < 0) return { samples: new Float32Array(0), trimmedHeadMs: Math.round(src.length*1000/sr),
      trimmedTailMs: 0, gain: 1, rmsBefore: 0, rmsAfter: 0, durationMs: 0 };
    for (let i = src.length - 1; i >= first; i--) if (Math.abs(src[i]) >= threshold) { last = i; break; }
    const from = Math.max(0, first - pad), to = Math.min(src.length, last + 1 + pad);
    const out = new Float32Array(to - from);
    let sum = 0, peak = 0;
    for (let i = first; i <= last; i++) { const v = src[i]; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
    const rms = Math.sqrt(sum / Math.max(1, last - first + 1));
    const target = o.targetRms != null ? o.targetRms : 0.12;
    let gain = rms > 0 ? target / rms : 1;
    gain = Math.max(0.35, Math.min(4, gain));
    if (peak * gain > 0.95) gain = 0.95 / peak;
    const fade = Math.min(Math.round(sr * (o.fadeMs != null ? o.fadeMs : TTS_FADE_MS) / 1000),
      Math.floor(out.length / 2));
    for (let i = 0; i < out.length; i++) {
      let g = gain;
      if (fade > 0 && i < fade) { const x = i / fade; g *= 0.5 - 0.5 * Math.cos(Math.PI * x); }
      if (fade > 0 && i >= out.length - fade) { const x = (out.length - 1 - i) / fade; g *= 0.5 - 0.5 * Math.cos(Math.PI * x); }
      out[i] = Math.max(-1, Math.min(1, src[from + i] * g));
    }
    return { samples: out, trimmedHeadMs: Math.round(from*1000/sr),
      trimmedTailMs: Math.round((src.length-to)*1000/sr), gain,
      rmsBefore: rms, rmsAfter: rms * gain, durationMs: Math.round(out.length*1000/sr) };
  }
  /* نص عدّادات القياس في الإعدادات — أرقام من جهاز المستخدم نفسه */
  function diagText(d) {
    d = d || {};
    const ms = (v) => (v == null || !isFinite(v)) ? 'لسه ما اتقاسش' : Math.round(v) + ' مللي ثانية';
    const gaps = (d.ttsGapsMs || []).length ? d.ttsGapsMs.map((g) => Math.round(g)).join('، ') + ' مللي ثانية' : 'لسه ما اتقاستش';
    return [
      'عدّادات قياس الصوت (نوني لايف):',
      '• زمن اتصال Gemini Live: ' + ms(d.liveConnectMs),
      '• أول صوت Live بعد الاتصال: ' + ms(d.liveFirstAudioMs),
      '• زمن رد الدور (من آخر كلامك لأول صوت الرد): ' + ms(d.liveTurnMs),
      '• مرات فراغ بفر الصوت (تقطيع): ' + (d.liveUnderruns || 0),
      '• أول صوت في قراءة الرد المكتوب: ' + ms(d.ttsFirstSoundMs),
      '• فجوات بين جمل القراءة: ' + gaps,
    ].join('\n');
  }
  function splitSentences(text){const s=String(text||'').trim();if(!s)return[];
    const parts=s.match(/[^.!؟?\n]+[.!؟?\n]*/g)||[s];const out=[];let cur='';
    for(const p of parts){if(cur&&(cur.length>=40||cur.length+p.length>240)){out.push(cur.trim());cur=p;}else cur+=p;}
    if(cur.trim())out.push(cur.trim());return out;}
  function buildTtsBody(text, voice, language) {
    return { contents: [{ role: 'user', parts: [{ text: String(text).slice(0, 4000) }] }],
      generationConfig: { responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Aoede' } },
          languageCode: language === 'en' ? 'en-US' : 'ar-EG' } } };
  }
  function extractGeminiAudio(data) {
    const parts = (((data || {}).candidates || [])[0] || {}).content;
    for (const part of (parts && parts.parts) || []) {
      const d = part.inlineData || part.inline_data;
      if (d && d.data) {
        const rate = parseInt(((d.mimeType || '').match(/rate=(\d+)/) || [])[1], 10) || 24000;
        return { data: d.data, mimeType: d.mimeType || 'audio/L16;codec=pcm;rate=24000', sampleRate: rate };
      }
    }
    return null;
  }
  return { MODELS, LIVE_CHUNK_MS, PLAYBACK_LEAD_MS, TTS_FALLBACK_MODELS,
           ttsModelsFrom, splitSentences, processTtsSamples, diagText, TTS_JOIN_GAP_MS, TTS_FADE_MS, buildTtsBody, extractGeminiAudio, GEMINI_TYPED_MODEL, GEMINI_TYPED_FALLBACKS, VOICES, PROVIDERS, LIVE_LABEL, TYPED_LABEL,
           providerById, resolveProviderId, providerStatusText, autoSwitchOrder,
           modelsFromResponse, preferFreeModels, liveModelsFrom, geminiTextModelsFrom, geminiTypedChain, isModelUnavailable, modelDescAr,
           systemInstruction, canUseVision, normalizeImageMime, cleanBase64, visionModelFor, visionHintAr, validateAttachment,
           defaultPromptFor, historyContentFor, ATTACH_LIMITS, IMAGE_MIMES, VIDEO_MIMES, AUDIO_MIMES,
           buildOpenAIRequest, buildGeminiRequest, geminiTypedModel,
           extractGeminiText, extractOpenAIText,
           providerErrorMessage, parseProviderError, emptyReplyError,
           cleanBaseUrl, isPrivateHost,
           buildSetup, buildAudioChunk, buildTextTurn,
           floatToPcm16, pcm16ToFloat, downsample, encodeWavPcm16,
           bytesToBase64, base64ToBytes, levelOf, micAttempts, micErrorAr };
});
