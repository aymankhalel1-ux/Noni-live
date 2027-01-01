// Noni Live Android UI: Gemini Live voice chat + typed chat, chat rectangle,
// encrypted keys via AndroidBridge (Keystore). Chat only, no execution.
(function () {
  'use strict';
  var P = window.NoniProtocol;
  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.AndroidBridge || null;

  // ---- bridge HTTP callbacks ----------------------------------------------
  var callbacks = {}, cbSeq = 0;
  window.__bridgeCallback = function (id, payload) {
    var cb = callbacks[id];
    delete callbacks[id];
    if (!cb) return;
    try { cb(JSON.parse(payload)); } catch (e) { cb({ error: String(e) }); }
  };
  function http(method, url, headers, body) {
    return new Promise(function (resolve) {
      if (!bridge) { resolve({ error: 'bridge unavailable' }); return; }
      var id = 'cb' + (++cbSeq);
      callbacks[id] = resolve;
      bridge.http(method, url, JSON.stringify(headers || {}), body || '', id);
    });
  }

  // ---- settings ------------------------------------------------------------
  var settings = JSON.parse(localStorage.getItem('noni-live-settings') || '{}');
  function saveSettingsLocal() {
    settings.provider = $('provider').value;
    settings.geminiModel = $('geminiModel').value;
    settings.geminiModelManual = $('geminiModelManual').value.trim();
    settings.claudeModel = $('claudeModel').value.trim();
    settings.openaiBase = $('openaiBase').value.trim();
    settings.openaiModel = $('openaiModel').value.trim();
    settings.voice = $('voice').value;
    settings.language = $('language').value;
    localStorage.setItem('noni-live-settings', JSON.stringify(settings));
  }
  function keyOf(name) { return bridge ? String(bridge.getKey(name) || '').trim() : ''; }
  function refreshKeyStates() {
    [['gemini', 'geminiKeyState'], ['claude', 'claudeKeyState'], ['openai', 'openaiKeyState']]
      .forEach(function (pair) {
        $(pair[1]).textContent = bridge && bridge.hasKey(pair[0]) ? '— محفوظ مشفر ✅' : '— مش محفوظ';
      });
  }
  var discoveredModels = Array.isArray(settings.geminiLiveModels)
    ? settings.geminiLiveModels : [];
  function fillModels(models) {
    var sel = $('geminiModel');
    var keep = sel.value || settings.geminiModel;
    sel.innerHTML = '';
    (models && models.length ? models : P.LIVE_MODELS).forEach(function (m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
    if (keep && Array.prototype.some.call(sel.options, function (o) { return o.value === keep; }))
      sel.value = keep;
  }
  // List ALL models for the key (paginated, pageSize=200, header auth —
  // exactly like desktop), keep the Live ones, persist and populate.
  function fetchGeminiLiveModels(key) {
    var all = [], token = '', pages = 0;
    function next() {
      return http('GET', P.modelsUrl(token), { 'x-goog-api-key': key }, '')
        .then(function (res) {
          if (res.error || res.status >= 400) {
            var e = new Error('HTTP ' + (res.status || '') + ' ' +
              String(res.error || res.body || '').slice(0, 200));
            e.name = 'LiveConnectionError'; e.isLive = true;
            throw e;
          }
          var data = JSON.parse(res.body);
          all = all.concat(data.models || []);
          token = data.nextPageToken || '';
          if (token && ++pages < 5) return next();
          discoveredModels = P.liveModelsFrom(all);
          settings.geminiLiveModels = discoveredModels;
          localStorage.setItem('noni-live-settings', JSON.stringify(settings));
          fillModels(discoveredModels);
          return discoveredModels;
        });
    }
    return next();
  }
  function restore() {
    fillModels(discoveredModels);
    if (settings.provider) $('provider').value = settings.provider;
    if (settings.geminiModelManual) $('geminiModelManual').value = settings.geminiModelManual;
    if (settings.claudeModel) $('claudeModel').value = settings.claudeModel;
    if (settings.openaiBase) $('openaiBase').value = settings.openaiBase;
    if (settings.openaiModel) $('openaiModel').value = settings.openaiModel;
    if (settings.voice) $('voice').value = settings.voice;
    if (settings.language) $('language').value = settings.language;
    refreshKeyStates();
  }

  // ---- chat UI -------------------------------------------------------------
  function bubble(text, cls) {
    var d = document.createElement('div');
    d.className = 'bubble ' + cls;
    d.textContent = text;
    $('chat').appendChild(d);
    $('chat').scrollTop = $('chat').scrollHeight;
    return d;
  }
  function setStatus(text, orbClass) {
    $('status').textContent = text;
    $('orb').className = orbClass || '';
    $('orb').id = 'orb';
  }
  bubble('أهلاً بيك في نوني لايف 💛 دردشة صوتية فورية، من غير تنفيذ أوامر.', 'sys');

  // ---- audio playback (24kHz chunks) --------------------------------------
  var playCtx = null, nextPlayTime = 0, playSources = [];
  function ensurePlayCtx() {
    if (!playCtx) playCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (playCtx.state === 'suspended') playCtx.resume();
    return playCtx;
  }
  function playPcm24k(base64) {
    var ctx = ensurePlayCtx();
    var floats = P.pcm16Base64ToFloat32(base64);
    var buffer = ctx.createBuffer(1, floats.length, 24000);
    buffer.copyToChannel(floats, 0);
    var src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    var start = Math.max(ctx.currentTime, nextPlayTime);
    src.start(start);
    nextPlayTime = start + buffer.duration;
    playSources.push(src);
    setStatus('بتتكلم…', 'speaking');
    src.onended = function () {
      playSources = playSources.filter(function (s) { return s !== src; });
      if (!playSources.length && session) setStatus('بيسمعك دلوقتي، اتكلم', 'listening');
    };
  }
  function stopPlayback() {
    playSources.forEach(function (s) { try { s.stop(); } catch (e) {} });
    playSources = [];
    nextPlayTime = 0;
  }
  function speakDevice(text) {
    try {
      var u = new SpeechSynthesisUtterance(text);
      u.lang = $('language').value === 'en' ? 'en-US' : 'ar-EG';
      var voices = speechSynthesis.getVoices();
      var match = voices.filter(function (v) {
        return v.lang && v.lang.toLowerCase().indexOf(u.lang.slice(0, 2)) === 0;
      })[0];
      if (match) u.voice = match;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch (e) { /* text bubble already shown */ }
  }

  // ---- microphone capture --------------------------------------------------
  var micStream = null, micCtx = null, micNode = null, micSource = null;
  var micPermissionResolve = null;
  window.__micPermissionResult = function (granted) {
    if (micPermissionResolve) {
      var resolve = micPermissionResolve;
      micPermissionResolve = null;
      resolve(!!granted);
    }
  };
  function ensureNativeMic() {
    if (!bridge) return Promise.resolve(true);
    if (bridge.micGranted()) return Promise.resolve(true);
    // Wait for the native Android permission answer BEFORE getUserMedia.
    // In 0.1.4 both raced, so WebView denied capture immediately (Error).
    return new Promise(function (resolve) {
      micPermissionResolve = resolve;
      bridge.requestMic();
      setTimeout(function () {
        if (micPermissionResolve === resolve) {
          micPermissionResolve = null;
          resolve(bridge.micGranted());
        }
      }, 120000);
    });
  }
  function getMic() {
    return ensureNativeMic().then(function (granted) {
      if (!granted) {
        var denied = new Error('Android microphone permission was not granted');
        denied.name = 'NotAllowedError'; denied.isMic = true;
        throw denied;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        var unsupported = new Error('mediaDevices unavailable, secureContext=' + window.isSecureContext);
        unsupported.name = 'NotSupportedError'; unsupported.isMic = true;
        throw unsupported;
      }
      var attempts = [
        { audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } },
        { audio: { channelCount: 1 } },
        { audio: true }
      ];
      var chain = Promise.reject(new Error('start'));
      var tagMic = function (e) { if (e) e.isMic = true; throw e; };
      attempts.forEach(function (c) {
        chain = chain.catch(function () { return navigator.mediaDevices.getUserMedia(c); });
      });
      return chain.catch(tagMic);
    });
  }
  function micErrorText(err) {
    var name = (err && err.name) || 'Error';
    var message = (err && err.message) || String(err || '');
    var detail = ' [' + name + (message ? ': ' + message : '') +
      ' | إذن الموبايل: ' + (bridge && bridge.micGranted() ? 'مسموح' : 'مش مسموح') +
      ' | سياق آمن: ' + (window.isSecureContext ? 'أيوه' : 'لا') + ']';
    if (name === 'NotAllowedError') return 'إذن الميكروفون مش مسموح — دوس «ابدأ الكلام» واسمح، أو افتح إعدادات التطبيق من زرار الميك في الإعدادات وفعّل الميكروفون.' + detail;
    if (name === 'NotFoundError') return 'مفيش ميكروفون متاح على الجهاز.' + detail;
    if (name === 'NotReadableError') return 'الميكروفون مشغول في تطبيق تاني — اقفله وجرب تاني.' + detail;
    if (name === 'NotSupportedError') return 'المتصفح الداخلي مش داعم فتح الميك هنا.' + detail;
    return 'مش قادرة أوصل للميكروفون.' + detail;
  }
  function startCapture(onChunk) {
    return getMic().then(function (stream) {
      micStream = stream;
      micCtx = new (window.AudioContext || window.webkitAudioContext)();
      micSource = micCtx.createMediaStreamSource(stream);
      var analyser = micCtx.createAnalyser();
      analyser.fftSize = 512;
      micSource.connect(analyser);
      var levelData = new Float32Array(analyser.fftSize);
      var levelTimer = setInterval(function () {
        analyser.getFloatTimeDomainData(levelData);
        $('level').style.width = Math.round(P.levelOf(levelData) * 100) + '%';
      }, 90);
      micStream._levelTimer = levelTimer;

      function emit(floats) {
        var down = P.downsampleTo16k(floats, micCtx.sampleRate);
        if (down.length) onChunk(P.floatToPcm16Base64(down));
      }
      // AudioWorklet first (blob module), ScriptProcessor fallback for WebViews without it.
      var workletCode = 'class C extends AudioWorkletProcessor{process(i){var c=i[0]&&i[0][0];' +
        'if(c)this.port.postMessage(c.slice(0));return true;}}registerProcessor("noni-cap",C);';
      var useFallback = function () {
        micNode = micCtx.createScriptProcessor(4096, 1, 1);
        micNode.onaudioprocess = function (e) { emit(e.inputBuffer.getChannelData(0).slice(0)); };
        micSource.connect(micNode);
        micNode.connect(micCtx.destination);
      };
      if (micCtx.audioWorklet && window.AudioWorkletNode) {
        var url = URL.createObjectURL(new Blob([workletCode], { type: 'application/javascript' }));
        return micCtx.audioWorklet.addModule(url).then(function () {
          micNode = new AudioWorkletNode(micCtx, 'noni-cap');
          micNode.port.onmessage = function (e) { emit(e.data); };
          micSource.connect(micNode);
        }).catch(useFallback);
      }
      useFallback();
      return null;
    });
  }
  function stopCapture() {
    if (micStream) {
      clearInterval(micStream._levelTimer);
      micStream.getTracks().forEach(function (t) { t.stop(); });
      micStream = null;
    }
    if (micNode) { try { micNode.disconnect(); } catch (e) {} micNode = null; }
    if (micCtx) { try { micCtx.close(); } catch (e) {} micCtx = null; }
    $('level').style.width = '0%';
  }

  // ---- Gemini Live session -------------------------------------------------
  var session = null; // {ws, modelIndex, preview}
  var history = [];
  var pendingUserBubble = null, pendingNoniBubble = null;

  function chosenGeminiModels() {
    var manual = $('geminiModelManual').value.trim().replace(/^models\//, '');
    var list = [];
    [manual, $('geminiModel').value].concat(discoveredModels, P.LIVE_MODELS)
      .forEach(function (m) { if (m && list.indexOf(m) === -1) list.push(m); });
    return list;
  }

  function connectLive(opts) {
    opts = opts || {};
    var key = keyOf('gemini');
    if (!key) {
      bubble('حط مفتاح Gemini الأول في الإعدادات.', 'sys');
      $('settings').classList.add('open');
      return Promise.reject(new Error('no key'));
    }
    // Populate candidates from the key itself first (desktop behaviour);
    // a list failure must not block trying the fallback models.
    var prepare = discoveredModels.length
      ? Promise.resolve()
      : fetchGeminiLiveModels(key).catch(function () { return null; });
    return prepare.then(function () { return connectWithModel(key, opts, 0, null); });
  }

  function connectWithModel(key, opts, index, lastClose) {
    var models = chosenGeminiModels();
    if (index >= models.length) {
      var err = new Error('كل موديلات Live فشلت. ' +
        (lastClose ? P.wsCloseAr(lastClose.code, lastClose.reason)
          : 'اتأكد من المفتاح والإنترنت، أو الحد المجاني خلص — جرب بعد شوية.'));
      err.name = 'LiveConnectionError'; err.isLive = true;
      return Promise.reject(err);
    }
    return new Promise(function (resolve, reject) {
      var ws = new WebSocket(P.liveUrl(key));
      ws.binaryType = 'arraybuffer'; // Gemini sends binary frames (desktop too)
      var settled = false, closeInfo = null;
      session = { ws: ws, modelIndex: index, preview: !!opts.preview };
      var timer = setTimeout(function () {
        if (!settled) { try { ws.close(); } catch (e) {} }
      }, 20000);
      function fail(info) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        bubble('موديل ' + models[index] + ' فشل: ' +
          P.wsCloseAr(info && info.code, info && info.reason) + ' — بجرب اللي بعده…', 'sys');
        connectWithModel(key, opts, index + 1, info).then(resolve, reject);
      }
      ws.onopen = function () {
        ws.send(JSON.stringify(P.setupMessage(models[index], $('voice').value, $('language').value)));
      };
      ws.onmessage = function (ev) {
        var handle = function (msg) {
          if (!msg) return;
          if (msg.setupComplete) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              setStatus('بيسمعك دلوقتي، اتكلم', 'listening');
              resolve(session);
              if (opts.onReady) opts.onReady(session);
            }
            return;
          }
          handleServer(msg);
        };
        if (ev.data && typeof ev.data.text === 'function') {
          ev.data.text().then(function (t) {
            try { handle(JSON.parse(t)); } catch (e) {}
          });
        } else handle(P.parseWsData(ev.data));
      };
      // onerror always precedes onclose; wait for the close code/reason
      // instead of rejecting early and losing the fallback chain.
      ws.onerror = function () { closeInfo = closeInfo || { code: 1006, reason: '' }; };
      ws.onclose = function (ev) {
        var info = { code: ev.code, reason: ev.reason || '' };
        var wasSession = session && session.ws === ws;
        if (wasSession && settled) session = null;
        if (!settled) fail(info);
        else if (wasSession && talking) {
          stopTalking();
          setStatus('الاتصال اتقفل: ' + P.wsCloseAr(info.code, info.reason) +
            ' — دوس «ابدأ الكلام» تاني');
        }
      };
    });
  }

  function handleServer(msg) {
    if (!session) return; // late chunks after stop are ignored
    var sc = msg.serverContent;
    if (!sc) return;
    if (sc.interrupted) stopPlayback();
    if (sc.inputTranscription && sc.inputTranscription.text) {
      if (!pendingUserBubble) pendingUserBubble = bubble('', 'me');
      pendingUserBubble.textContent += sc.inputTranscription.text;
      $('chat').scrollTop = $('chat').scrollHeight;
    }
    if (sc.outputTranscription && sc.outputTranscription.text) {
      if (!pendingNoniBubble) pendingNoniBubble = bubble('', 'noni');
      pendingNoniBubble.textContent += sc.outputTranscription.text;
      $('chat').scrollTop = $('chat').scrollHeight;
    }
    var parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    parts.forEach(function (part) {
      if (part.inlineData && part.inlineData.data) playPcm24k(part.inlineData.data);
      if (part.text) {
        if (!pendingNoniBubble) pendingNoniBubble = bubble('', 'noni');
        pendingNoniBubble.textContent += part.text;
      }
    });
    if (sc.turnComplete) {
      if (pendingUserBubble && pendingUserBubble.textContent)
        history.push({ role: 'user', content: pendingUserBubble.textContent });
      if (pendingNoniBubble && pendingNoniBubble.textContent)
        history.push({ role: 'assistant', content: pendingNoniBubble.textContent });
      pendingUserBubble = null;
      pendingNoniBubble = null;
    }
  }

  // ---- talk button ---------------------------------------------------------
  var talking = false;
  function stopTalking() {
    talking = false;
    $('talkBtn').textContent = 'ابدأ الكلام';
    $('talkBtn').classList.remove('on');
    stopCapture();
    stopPlayback();
    if (session) { try { session.ws.close(); } catch (e) {} session = null; }
    setStatus('جاهزة، دوس «ابدأ الكلام» أو اكتب تحت');
  }
  $('talkBtn').addEventListener('click', function () {
    if (talking) { stopTalking(); return; }
    if ($('provider').value !== 'gemini') {
      bubble('الصوت الفوري على Gemini Live بس — غيّر المزود في الإعدادات أو اكتب تحت.', 'sys');
      return;
    }
    saveSettingsLocal();
    talking = true;
    $('talkBtn').textContent = 'وقف الكلام';
    $('talkBtn').classList.add('on');
    setStatus('بفتح الميك والاتصال…', 'listening');
    startCapture(function (base64) {
      if (session && session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(JSON.stringify(P.audioChunkMessage(base64)));
      }
    }).then(function () {
      return connectLive({});
    }).catch(function (err) {
      var text = err && err.isMic ? micErrorText(err)
        : (err && err.message) ||
          'الاتصال فشل — الموديلات مش متاحة أو الحد المجاني خلص، جرب بعد شوية';
      bubble(text, 'sys');
      stopTalking();
      setStatus(text);
    });
  });

  // ---- typed chat ----------------------------------------------------------
  function sendTyped() {
    var text = $('textInput').value.trim();
    if (!text) return;
    $('textInput').value = '';
    bubble(text, 'me');
    history.push({ role: 'user', content: text });
    saveSettingsLocal();
    var provider = $('provider').value;

    if (provider === 'gemini') {
      var send = function (s) {
        pendingNoniBubble = null;
        s.ws.send(JSON.stringify(P.textTurnMessage(text)));
      };
      if (session && session.ws.readyState === WebSocket.OPEN) send(session);
      else connectLive({ onReady: send }).catch(function (err) {
        bubble((err && err.message) ||
          'مش قادرة أوصل لـGemini Live — اختبر الاتصال من الإعدادات.', 'sys');
      });
      return;
    }

    setStatus('بتفكر…');
    var done = function (reply) {
      if (reply) {
        bubble(reply, 'noni');
        history.push({ role: 'assistant', content: reply });
        speakDevice(reply);
      }
      setStatus('جاهزة');
    };
    if (provider === 'claude') {
      var ck = keyOf('claude');
      if (!ck) { bubble('حط مفتاح Claude الأول في الإعدادات.', 'sys'); return; }
      http('POST', 'https://api.anthropic.com/v1/messages', {
        'content-type': 'application/json',
        'x-api-key': ck,
        'anthropic-version': '2023-06-01'
      }, P.claudeBody($('claudeModel').value.trim(), history)).then(function (res) {
        if (res.error || res.status >= 400) {
          bubble('Claude رد بخطأ: ' + (res.error || res.status), 'sys'); setStatus('جاهزة'); return;
        }
        done(P.claudeText(JSON.parse(res.body)));
      });
    } else {
      var ok = keyOf('openai');
      var base = $('openaiBase').value.trim().replace(/\/$/, '');
      if (!ok || !$('openaiModel').value.trim()) {
        bubble('حط مفتاح وموديل OpenAI-compatible الأول في الإعدادات.', 'sys'); return;
      }
      http('POST', base + '/chat/completions', {
        'content-type': 'application/json',
        'authorization': 'Bearer ' + ok
      }, P.openAiBody($('openaiModel').value.trim(), history)).then(function (res) {
        if (res.error || res.status >= 400) {
          bubble('الخدمة ردت بخطأ: ' + (res.error || res.status), 'sys'); setStatus('جاهزة'); return;
        }
        done(P.openAiText(JSON.parse(res.body)));
      });
    }
  }
  $('sendBtn').addEventListener('click', sendTyped);
  $('textInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendTyped(); });

  // ---- settings actions ----------------------------------------------------
  $('settingsBtn').addEventListener('click', function () {
    $('settings').classList.toggle('open');
    $('settings').scrollTop = 0;
    refreshKeyStates();
  });
  $('closeSettings').addEventListener('click', function () {
    $('settings').classList.remove('open');
  });
  $('openAppSettings').addEventListener('click', function () {
    if (bridge && bridge.openAppSettings) bridge.openAppSettings();
  });
  function exitApp() {
    stopTalking();
    try { speechSynthesis.cancel(); } catch (e) {}
    if (bridge) bridge.exitApp();
  }
  $('exitBtn').addEventListener('click', exitApp);
  $('exitSettings').addEventListener('click', exitApp);
  document.querySelectorAll('[data-open]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (bridge) bridge.openUrl(btn.getAttribute('data-open'));
    });
  });
  $('saveSettings').addEventListener('click', function () {
    if (!bridge) return;
    [['geminiKey', 'gemini'], ['claudeKey', 'claude'], ['openaiKey', 'openai']].forEach(function (pair) {
      var v = $(pair[0]).value.trim();
      if (v) { bridge.saveKey(pair[1], v); $(pair[0]).value = ''; }
    });
    saveSettingsLocal();
    refreshKeyStates();
    bubble('اتحفظت الإعدادات والمفاتيح مشفرة ✅', 'sys');
  });
  [['clearGemini', 'gemini'], ['clearClaude', 'claude'], ['clearOpenai', 'openai']].forEach(function (pair) {
    $(pair[0]).addEventListener('click', function () {
      if (bridge) bridge.clearKey(pair[1]);
      refreshKeyStates();
    });
  });

  $('testGemini').addEventListener('click', function () {
    var key = $('geminiKey').value.trim() || keyOf('gemini');
    if (!key) { bubble('حط مفتاح Gemini الأول.', 'sys'); return; }
    bubble('بختبر اتصال Gemini…', 'sys');
    fetchGeminiLiveModels(key).then(function (models) {
      bubble('اتصال Gemini شغال ✅ موديلات Live المتاحة لمفتاحك (' + models.length + '): ' +
        (models.length ? models.join('، ')
          : 'مفيش موديل Live ظاهر لمفتاحك — هيتجرب الاحتياطي، ولو فشل يبقى المفتاح أو الحد المجاني'), 'sys');
    }).catch(function (err) {
      bubble('اختبار Gemini فشل: ' + ((err && err.message) || err), 'sys');
    });
  });
  $('testClaude').addEventListener('click', function () {
    var key = $('claudeKey').value.trim() || keyOf('claude');
    if (!key) { bubble('حط مفتاح Claude الأول.', 'sys'); return; }
    http('GET', 'https://api.anthropic.com/v1/models', {
      'x-api-key': key, 'anthropic-version': '2023-06-01'
    }, '').then(function (res) {
      bubble(res.error || res.status >= 400
        ? 'اختبار Claude فشل: ' + (res.error || res.status)
        : 'اتصال Claude شغال ✅', 'sys');
    });
  });
  $('testOpenai').addEventListener('click', function () {
    var key = $('openaiKey').value.trim() || keyOf('openai');
    var base = $('openaiBase').value.trim().replace(/\/$/, '');
    if (!key) { bubble('حط المفتاح الأول.', 'sys'); return; }
    http('GET', base + '/models', { 'authorization': 'Bearer ' + key }, '').then(function (res) {
      bubble(res.error || res.status >= 400
        ? 'اختبار الخدمة فشل: ' + (res.error || res.status)
        : 'الاتصال شغال ✅', 'sys');
    });
  });

  $('previewVoice').addEventListener('click', function () {
    saveSettingsLocal();
    if (!keyOf('gemini')) {
      bubble('معاينة تقريبية بصوت الموبايل عشان مفيش مفتاح Gemini محفوظ.', 'sys');
      speakDevice('أهلاً بيك يا أيمن، أنا نوني.');
      return;
    }
    bubble('بجرب الصوت المختار على Gemini Live…', 'sys');
    connectLive({
      preview: true,
      onReady: function (s) {
        pendingNoniBubble = null;
        s.ws.send(JSON.stringify(P.textTurnMessage('قول بالعربي المصري: أهلاً بيك يا أيمن، أنا نوني، ده صوتي.')));
        setTimeout(function () {
          if (session && session.preview) {
            try { session.ws.close(); } catch (e) {}
            session = null;
            setStatus('جاهزة');
          }
        }, 12000);
      }
    }).catch(function () { bubble('معاينة الصوت فشلت — اختبر الاتصال الأول.', 'sys'); });
  });

  $('micTest').addEventListener('click', function () {
    bubble('بختبر الميك، اتكلم ثانيتين…', 'sys');
    var peak = 0;
    startCapture(function () {}).then(function () {
      var timer = setInterval(function () {
        peak = Math.max(peak, parseFloat($('level').style.width) / 100 || 0);
      }, 90);
      setTimeout(function () {
        clearInterval(timer);
        stopCapture();
        bubble(peak > 0.25 ? '🟢 الميك شغال والصوت واضح'
          : peak > 0.03 ? '🟡 الميك شغال بس الصوت واطي، قرّب الموبايل'
          : '🔴 الميك مش لاقط صوت — اتأكد من إذن الميكروفون للتطبيق', 'sys');
      }, 2500);
    }).catch(function (err) {
      bubble(micErrorText(err), 'sys');
    });
  });

  restore();
})();
