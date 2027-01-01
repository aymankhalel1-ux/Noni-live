// Pure protocol helpers for Noni Live (Gemini Live + Claude + OpenAI-compatible).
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
    openAiText: openAiText
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NoniProtocol = api;
})(typeof window !== 'undefined' ? window : globalThis);
