// Noni Live Android 0.1.7 UI: model picker + Gemini Live voice + typed chat,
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

  // ---- settings / providers (0.1.7) ---------------------------------------
  var settings = JSON.parse(localStorage.getItem('noni-live-settings') || '{}');
  // Migrate 0.1.6 flat fields into per-provider maps.
  settings.models = settings.models || {};
  settings.manualModels = settings.manualModels || {};
  settings.bases = settings.bases || {};
  settings.discovered = settings.discovered || {};
  if (settings.geminiModel && !settings.models.gemini) settings.models.gemini = settings.geminiModel;
  if (settings.geminiModelManual && !settings.manualModels.gemini) settings.manualModels.gemini = settings.geminiModelManual;
  if (settings.claudeModel && !settings.manualModels.claude) settings.manualModels.claude = settings.claudeModel;
  if (settings.openaiModel && !settings.manualModels.openai) settings.manualModels.openai = settings.openaiModel;
  if (settings.openaiBase && !settings.bases.openai) settings.bases.openai = settings.openaiBase;
  if (Array.isArray(settings.geminiLiveModels) && !settings.discovered.gemini)
    settings.discovered.gemini = settings.geminiLiveModels;
  if (!settings.provider || !P.PROVIDERS.some(function (x) { return x.id === settings.provider; }))
    settings.provider = 'gemini';
  if (typeof settings.autoSwitch !== 'boolean') settings.autoSwitch = false; // OFF by default

  function persist() { localStorage.setItem('noni-live-settings', JSON.stringify(settings)); }
  function currentProviderId() { return settings.provider; }
  function baseOf(id) {
    var prov = P.providerById(id);
    return String(settings.bases[id] || prov.baseUrl).replace(/\/+$/, '');
  }
  function manualOf(id) { return String(settings.manualModels[id] || '').trim(); }
  function modelOf(id) {
    return manualOf(id) || settings.models[id] || P.providerById(id).defaultModel || '';
  }
  function keyOf(name) { return bridge ? String(bridge.getKey(name) || '').trim() : ''; }
  function hasKey(id) { return !!(bridge && bridge.hasKey(id)); }

  function collectFromDom() {
    P.PROVIDERS.forEach(function (prov) {
      var sel = $('model-' + prov.id), man = $('manual-' + prov.id), base = $('base-' + prov.id);
      if (sel && sel.value) settings.models[prov.id] = sel.value;
      if (man) settings.manualModels[prov.id] = man.value.trim();
      if (base) settings.bases[prov.id] = base.value.trim();
    });
    settings.voice = $('voice').value;
    settings.language = $('language').value;
  }
  function saveSettingsLocal() { collectFromDom(); persist(); refreshPicker(); }

  // ---- model picker (DuckDuckGo style) + provider accordions ---------------
  function refreshPicker() {
    var prov = P.providerById(currentProviderId());
    $('curProviderName').textContent = prov.name;
    $('curModelName').textContent = modelOf(prov.id) || 'اختار موديل من الإعدادات';
    $('autoSwitch').checked = !!settings.autoSwitch;
    $('autoSwitchSettings').checked = !!settings.autoSwitch;
    var list = $('pickerList');
    list.innerHTML = '';
    P.PROVIDERS.forEach(function (pr) {
      var b = document.createElement('button');
      b.className = 'pickerItem' + (pr.id === currentProviderId() ? ' selected' : '');
      b.setAttribute('data-provider', pr.id);
      var check = document.createElement('span');
      check.className = 'check';
      check.textContent = pr.id === currentProviderId() ? '✓' : '';
      var body = document.createElement('span');
      var name = document.createElement('span'); name.className = 'pname'; name.textContent = pr.name;
      var desc = document.createElement('span'); desc.className = 'pdesc'; desc.style.display = 'block';
      desc.textContent = pr.desc;
      var model = document.createElement('span'); model.className = 'pmodel'; model.style.display = 'block';
      model.textContent = modelOf(pr.id);
      body.appendChild(name); body.appendChild(desc); body.appendChild(model);
      if (!hasKey(pr.id)) {
        var nk = document.createElement('span'); nk.className = 'nokey'; nk.style.display = 'block';
        nk.textContent = 'مفيش مفتاح محفوظ — حطه من الإعدادات';
        body.appendChild(nk);
      }
      b.appendChild(check); b.appendChild(body);
      b.addEventListener('click', function () { selectProvider(pr.id, true); });
      list.appendChild(b);
    });
    refreshKeyStates();
  }
  function selectProvider(id, announce) {
    var wasLive = currentProviderId() === 'gemini';
    settings.provider = id;
    persist();
    if (wasLive && id !== 'gemini' && typeof stopTalking === 'function' && talking) stopTalking();
    $('picker').classList.remove('open');
    refreshPicker();
    if (announce) {
      var prov = P.providerById(id);
      bubble('النموذج المختار دلوقتي: ' + prov.name +
        (modelOf(id) ? ' (' + modelOf(id) + ')' : '') +
        (hasKey(id) ? '' : ' — لسه محتاج تحط مفتاحه في الإعدادات'), 'sys');
      setStatus(id === 'gemini' ? 'جاهزة، دوس «ابدأ الكلام» أو اكتب تحت'
        : 'جاهزة، اكتب تحت والرد هيظهر ويتقال بصوت');
    }
  }
  function setAutoSwitch(on) {
    settings.autoSwitch = !!on;
    persist();
    $('autoSwitch').checked = !!on;
    $('autoSwitchSettings').checked = !!on;
    bubble(on ? 'التبديل التلقائي اشتغل: لو خلص حد النموذج أو فشل هجرب اللي بعده اللي له مفتاح وأنبهك.'
              : 'التبديل التلقائي اتقفل — التبديل يدوي بس.', 'sys');
  }

  function fillModelSelect(id) {
    var sel = $('model-' + id);
    if (!sel) return;
    var prov = P.providerById(id);
    var models = settings.discovered[id] && settings.discovered[id].length
      ? settings.discovered[id]
      : (id === 'gemini' ? P.LIVE_MODELS : (prov.defaultModel ? [prov.defaultModel] : []));
    var keep = settings.models[id] || prov.defaultModel;
    sel.innerHTML = '';
    models.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
    if (keep && models.indexOf(keep) !== -1) sel.value = keep;
    else if (models.length) { sel.value = models[0]; settings.models[id] = models[0]; }
  }
  function refreshKeyStates() {
    P.PROVIDERS.forEach(function (prov) {
      var el = $('keyState-' + prov.id);
      if (el) el.textContent = hasKey(prov.id) ? '— محفوظ مشفر ✅' : '— مش محفوظ';
      var mark = $('selMark-' + prov.id);
      if (mark) mark.textContent = prov.id === currentProviderId() ? ' ✓ المختار' : '';
    });
  }
  function buildProviderSettings() {
    var host = $('providerSettings');
    host.innerHTML = '';
    P.PROVIDERS.forEach(function (prov) {
      var box = document.createElement('details');
      box.className = 'providerBox';
      box.id = 'box-' + prov.id;
      var sum = document.createElement('summary');
      sum.textContent = prov.name;
      var mark = document.createElement('span'); mark.id = 'selMark-' + prov.id;
      var desc = document.createElement('span'); desc.className = 'pdesc'; desc.textContent = prov.desc;
      sum.appendChild(mark); sum.appendChild(desc);
      box.appendChild(sum);
      if (prov.warn) {
        var w = document.createElement('p'); w.className = 'warn'; w.textContent = prov.warn;
        box.appendChild(w);
      }
      var label = document.createElement('label');
      label.textContent = 'مفتاح ' + prov.name + ' ';
      var state = document.createElement('span'); state.id = 'keyState-' + prov.id;
      label.appendChild(state);
      box.appendChild(label);
      var key = document.createElement('input');
      key.type = 'password'; key.id = 'key-' + prov.id;
      key.placeholder = 'الصق المفتاح مرة واحدة'; key.autocomplete = 'off';
      box.appendChild(key);
      if (prov.kind === 'openai') {
        var bl = document.createElement('label'); bl.textContent = 'رابط الخدمة';
        var base = document.createElement('input');
        base.type = 'text'; base.id = 'base-' + prov.id; base.value = baseOf(prov.id);
        base.setAttribute('dir', 'ltr');
        box.appendChild(bl); box.appendChild(base);
      }
      var ml = document.createElement('label');
      ml.textContent = prov.id === 'gemini' ? 'موديل Gemini Live' : 'الموديل (من مفتاحك بعد اختبار الاتصال)';
      var sel = document.createElement('select'); sel.id = 'model-' + prov.id;
      var man = document.createElement('input');
      man.type = 'text'; man.id = 'manual-' + prov.id;
      man.placeholder = 'أو اكتب اسم موديل بنفسك (اختياري — بيسبق القائمة)';
      man.value = manualOf(prov.id);
      box.appendChild(ml); box.appendChild(sel); box.appendChild(man);
      var row = document.createElement('div'); row.className = 'row';
      [['هات مفتاح ' + prov.name, function () { if (bridge) bridge.openUrl(prov.keyUrl); }],
       ['اختبر الاتصال', function () { testProvider(prov.id); }],
       ['اختار ده ✓', function () { selectProvider(prov.id, true); }],
       ['امسح المفتاح', function () {
          if (bridge) bridge.clearKey(prov.id);
          refreshPicker();
          bubble('اتمسح مفتاح ' + prov.name, 'sys');
        }]].forEach(function (pair) {
        var btn = document.createElement('button');
        btn.textContent = pair[0];
        if (pair[0].indexOf('امسح') === 0) btn.className = 'ghost';
        btn.addEventListener('click', pair[1]);
        row.appendChild(btn);
      });
      box.appendChild(row);
      host.appendChild(box);
      fillModelSelect(prov.id);
    });
  }

  // List ALL Gemini models for the key (paginated, pageSize=200, header auth —
  // exactly like desktop), keep the Live ones, persist and populate.
  function fetchGeminiLiveModels(key) {
    var all = [], token = '', pages = 0;
    function next() {
      return http('GET', P.modelsUrl(token), { 'x-goog-api-key': key }, '')
        .then(function (res) {
          if (res.error || res.status >= 400) {
            var e = new Error('HTTP ' + (res.status || '') + ' ' +
              String(res.error || res.body || '').slice(0, 200));
            e.name = 'LiveConnectionError'; e.isLive = true; e.status = res.status;
            throw e;
          }
          var data = JSON.parse(res.body);
          all = all.concat(data.models || []);
          token = data.nextPageToken || '';
          if (token && ++pages < 5) return next();
          settings.discovered.gemini = P.liveModelsFrom(all);
          settings.geminiLiveModels = settings.discovered.gemini;
          persist();
          fillModelSelect('gemini');
          refreshPicker();
          return settings.discovered.gemini;
        });
    }
    return next();
  }
  function authHeaders(prov, key) {
    if (prov.kind === 'claude') return {
      'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
    var h = { 'content-type': 'application/json', 'authorization': 'Bearer ' + key };
    if (prov.id === 'openrouter') { h['x-title'] = 'Noni Live'; }
    return h;
  }
  // Test connection = fetch the model list with the user's own key and fill it.
  function testProvider(id) {
    collectFromDom();
    var prov = P.providerById(id);
    var key = ($('key-' + id) && $('key-' + id).value.trim()) || keyOf(id);
    if (!key) { bubble('حط مفتاح ' + prov.name + ' الأول.', 'sys'); return Promise.resolve(false); }
    bubble('بختبر اتصال ' + prov.name + '…', 'sys');
    if (id === 'gemini') {
      return fetchGeminiLiveModels(key).then(function (models) {
        bubble('اتصال Gemini شغال ✅ موديلات Live المتاحة لمفتاحك (' + models.length + '): ' +
          (models.length ? models.join('، ')
            : 'مفيش موديل Live ظاهر لمفتاحك — هيتجرب الاحتياطي، ولو فشل يبقى المفتاح أو الحد المجاني'), 'sys');
        return true;
      }).catch(function (err) {
        bubble('اختبار Gemini فشل: ' + ((err && err.message) || err), 'sys');
        return false;
      });
    }
    var url = P.providerModelsUrl(prov, baseOf(id));
    if (!P.isAllowedUrl(url)) {
      bubble('الرابط ده مش في قائمة الخدمات المعروفة (https بس): ' + url, 'sys');
      return Promise.resolve(false);
    }
    return http('GET', url, authHeaders(prov, key), '').then(function (res) {
      if (res.error || res.status >= 400) {
        bubble('اختبار ' + prov.name + ' فشل: ' + (res.error || ('HTTP ' + res.status)) +
          (prov.warn ? ' — ' + prov.warn : ''), 'sys');
        return false;
      }
      var models = [];
      try { models = P.modelsFromResponse(prov, JSON.parse(res.body)); } catch (e) {}
      if (models.length) {
        settings.discovered[id] = models;
        if (!settings.models[id] || models.indexOf(settings.models[id]) === -1)
          settings.models[id] = models[0];
        persist();
        fillModelSelect(id);
        refreshPicker();
      }
      bubble('اتصال ' + prov.name + ' شغال ✅' +
        (models.length ? ' الموديلات المتاحة لمفتاحك (' + models.length + '): ' +
          models.slice(0, 12).join('، ') + (models.length > 12 ? '…' : '')
          : ' بس قائمة الموديلات فاضية — اكتب اسم موديل يدوياً'), 'sys');
      return true;
    });
  }
  function restore() {
    buildProviderSettings();
    if (settings.voice) $('voice').value = settings.voice;
    if (settings.language) $('language').value = settings.language;
    refreshPicker();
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
    var manual = manualOf('gemini').replace(/^models\//, '');
    var list = [];
    [manual, settings.models.gemini].concat(settings.discovered.gemini || [], P.LIVE_MODELS)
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
    var prepare = (settings.discovered.gemini || []).length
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
    if (currentProviderId() !== 'gemini') {
      bubble('الصوت الفوري على Gemini Live بس — اختار Gemini Live من قائمة النماذج أو اكتب تحت.', 'sys');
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
  // One attempt on a text provider; resolves reply text or throws {status,quota}.
  function attemptTextProvider(id) {
    var prov = P.providerById(id);
    var key = keyOf(id);
    var model = modelOf(id);
    if (!key) {
      var e1 = new Error('حط مفتاح ' + prov.name + ' الأول في الإعدادات.');
      e1.noKey = true; return Promise.reject(e1);
    }
    if (!model) {
      var e2 = new Error('اختار موديل ' + prov.name + ' من الإعدادات (اختبر الاتصال عشان القائمة تتعبّى) أو اكتب اسم موديل يدوياً.');
      e2.noKey = true; return Promise.reject(e2);
    }
    var url = P.chatUrl(prov, baseOf(id));
    if (!P.isAllowedUrl(url)) {
      var e3 = new Error('رابط ' + prov.name + ' مش في قائمة الخدمات المعروفة (https بس): ' + url);
      e3.noKey = true; return Promise.reject(e3);
    }
    var body = prov.kind === 'claude' ? P.claudeBody(model, history) : P.openAiBody(model, history);
    return http('POST', url, authHeaders(prov, key), body).then(function (res) {
      if (res.error || res.status >= 400) {
        var err = new Error(prov.name + ' رد بخطأ: ' + (res.error || ('HTTP ' + res.status)) +
          (P.isQuotaFailure(res.status, res.body) ? ' (الحد/الرصيد خلص غالباً)' : ''));
        err.status = res.status;
        err.quota = P.isQuotaFailure(res.status, res.body);
        throw err;
      }
      var reply = '';
      try {
        var data = JSON.parse(res.body);
        reply = prov.kind === 'claude' ? P.claudeText(data) : P.openAiText(data);
      } catch (e) {}
      if (!reply) throw new Error(prov.name + ' رد من غير نص.');
      return reply;
    });
  }
  function sendTyped() {
    var text = $('textInput').value.trim();
    if (!text) return;
    $('textInput').value = '';
    bubble(text, 'me');
    history.push({ role: 'user', content: text });
    saveSettingsLocal();
    var provider = currentProviderId();

    if (provider === 'gemini') {
      var send = function (s) {
        pendingNoniBubble = null;
        s.ws.send(JSON.stringify(P.textTurnMessage(text)));
      };
      if (session && session.ws.readyState === WebSocket.OPEN) { send(session); return; }
      connectLive({ onReady: send }).catch(function (err) {
        if (settings.autoSwitch) {
          bubble('Gemini Live فشل — التبديل التلقائي شغال، بجرب مزود مكتوب له مفتاح…', 'sys');
          tryTextChain(P.autoSwitchOrder('gemini', hasKey, ['claude', 'openai']), err);
        } else {
          bubble((err && err.message) ||
            'مش قادرة أوصل لـGemini Live — اختبر الاتصال من الإعدادات.', 'sys');
        }
      });
      return;
    }
    setStatus('بتفكر…');
    tryTextChain([provider].concat(
      settings.autoSwitch ? P.autoSwitchOrder(provider, hasKey, ['claude', 'openai']) : []), null);
  }
  // Manual by default: chain has one provider. Auto-switch ON: on failure/quota
  // try the next provider that has a key, with a bubble notice, and select it.
  function tryTextChain(chain, lastErr) {
    if (!chain.length) {
      bubble(lastErr ? (lastErr.message || String(lastErr)) +
          (settings.autoSwitch ? ' — ومفيش مزود تاني له مفتاح محفوظ أجربه.' : '')
        : 'مفيش مزود متاح.', 'sys');
      setStatus('جاهزة');
      return;
    }
    var id = chain[0];
    var prov = P.providerById(id);
    attemptTextProvider(id).then(function (reply) {
      if (id !== currentProviderId()) {
        settings.provider = id;
        persist();
        refreshPicker();
        bubble('بدّلت تلقائياً إلى ' + prov.name + ' (' + modelOf(id) + ') ✅', 'sys');
      }
      bubble(reply, 'noni');
      history.push({ role: 'assistant', content: reply });
      speakDevice(reply);
      setStatus('جاهزة');
    }).catch(function (err) {
      if (settings.autoSwitch && chain.length > 1 && !err.noKey) {
        bubble(prov.name + ' فشل' + (err.quota ? ' (الحد خلص)' : '') +
          ' — بجرب ' + P.providerById(chain[1]).name + '…', 'sys');
        tryTextChain(chain.slice(1), err);
      } else {
        bubble(err.message || String(err), 'sys');
        setStatus('جاهزة');
      }
    });
  }
  $('sendBtn').addEventListener('click', sendTyped);
  $('textInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') sendTyped(); });

  // ---- settings / picker actions ------------------------------------------
  $('modelPickerBtn').addEventListener('click', function () {
    collectFromDom(); persist(); refreshPicker();
    $('picker').classList.add('open');
    $('picker').scrollTop = 0;
  });
  $('closePicker').addEventListener('click', function () {
    $('picker').classList.remove('open');
  });
  $('autoSwitch').addEventListener('change', function () { setAutoSwitch($('autoSwitch').checked); });
  $('autoSwitchSettings').addEventListener('change', function () {
    setAutoSwitch($('autoSwitchSettings').checked);
  });
  $('settingsBtn').addEventListener('click', function () {
    $('settings').classList.toggle('open');
    $('settings').scrollTop = 0;
    refreshPicker();
  });
  $('closeSettings').addEventListener('click', function () {
    saveSettingsLocal();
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
  $('saveSettings').addEventListener('click', function () {
    if (!bridge) { bubble('الحفظ المشفر محتاج التطبيق نفسه.', 'sys'); return; }
    var saved = 0;
    P.PROVIDERS.forEach(function (prov) {
      var input = $('key-' + prov.id);
      var v = input ? input.value.trim() : '';
      if (v) { if (bridge.saveKey(prov.id, v)) saved++; input.value = ''; }
    });
    saveSettingsLocal();
    refreshPicker();
    bubble('اتحفظت الإعدادات' + (saved ? ' و' + saved + ' مفتاح مشفر' : '') + ' ✅', 'sys');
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
