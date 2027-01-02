// Noni Live Android UI: model picker + Gemini Live voice + typed/vision chat
// + attachments + dictation. Encrypted keys via AndroidBridge (Keystore).
// Chat only, no execution. Manual provider switching; auto-switch OFF default.
(function () {
  'use strict';
  var P = window.NoniProtocol;
  var $ = function (id) { return document.getElementById(id); };
  var bridge = window.AndroidBridge || null;

  // ---- bridge HTTP callbacks (60s timeout + cleanup) -----------------------
  var callbacks = {}, cbSeq = 0;
  window.__bridgeCallback = function (id, payload) {
    var entry = callbacks[id];
    delete callbacks[id];
    if (!entry) return;
    clearTimeout(entry.timer);
    try { entry.resolve(JSON.parse(payload)); }
    catch (e) { entry.resolve({ error: String(e) }); }
  };
  function http(method, url, headers, body) {
    return new Promise(function (resolve) {
      if (!bridge) { resolve({ error: 'bridge unavailable' }); return; }
      var id = 'cb' + (++cbSeq);
      var timer = setTimeout(function () {
        if (callbacks[id]) {
          delete callbacks[id];
          resolve({ error: 'انتهت مهلة الانتظار (60 ثانية) من غير رد من الخدمة' });
        }
      }, 60000);
      callbacks[id] = { resolve: resolve, timer: timer };
      try {
        bridge.http(method, url, JSON.stringify(headers || {}), body || '', id);
      } catch (e) {
        clearTimeout(timer);
        delete callbacks[id];
        resolve({ error: String(e && e.message || e) });
      }
    });
  }

  // ---- settings / providers ------------------------------------------------
  var settings = {};
  try { settings = JSON.parse(localStorage.getItem('noni-live-settings') || '{}'); } catch (e) {}
  settings.models = settings.models || {};
  settings.manualModels = settings.manualModels || {};
  settings.discovered = settings.discovered || {};
  settings.status = settings.status || {};           // per-provider test status
  settings.typedModels = settings.typedModels || {}; // gemini typed/vision model
  // Migrate old flat fields; drop removed providers and the old baseUrl field
  // (fixed endpoints only — the native whitelist rejects custom domains).
  if (settings.geminiModel && !settings.models.gemini) settings.models.gemini = settings.geminiModel;
  if (settings.geminiModelManual && !settings.manualModels.gemini)
    settings.manualModels.gemini = settings.geminiModelManual;
  if (Array.isArray(settings.geminiLiveModels) && !settings.discovered.gemini)
    settings.discovered.gemini = settings.geminiLiveModels;
  delete settings.bases;
  ['models', 'manualModels', 'discovered', 'status'].forEach(function (map) {
    P.REMOVED_PROVIDER_IDS.forEach(function (id) { delete settings[map][id]; });
  });
  // Saved selection of a removed provider (claude/openai/deepseek/github)
  // falls back to Gemini.
  settings.provider = P.resolveProviderId(settings.provider);
  if (typeof settings.autoSwitch !== 'boolean') settings.autoSwitch = false; // OFF by default

  function persist() {
    try { localStorage.setItem('noni-live-settings', JSON.stringify(settings)); } catch (e) {}
  }
  function currentProviderId() { return settings.provider; }
  function manualOf(id) { return String(settings.manualModels[id] || '').trim(); }
  function modelOf(id) {
    return manualOf(id) || settings.models[id] || P.providerById(id).defaultModel || '';
  }
  // Model used for typed chat: Gemini has a separate REST model, others reuse.
  function typedModelOf(id) {
    if (id !== 'gemini') return modelOf(id);
    return String(settings.geminiTypedManual || '').trim() ||
      settings.typedModels.gemini || P.providerById('gemini').defaultTypedModel;
  }
  function language() { return $('language') ? $('language').value : (settings.language || 'ar'); }
  function keyOf(name) { return bridge ? String(bridge.getKey(name) || '').trim() : ''; }
  function hasKey(id) { return !!(bridge && bridge.hasKey(id)); }
  function statusOf(id) { return settings.status[id] || null; }
  function setStatusOf(id, state, detail) {
    settings.status[id] = { state: state, detail: detail || '', at: Date.now() };
    persist();
    refreshPicker();
  }

  function collectFromDom() {
    P.PROVIDERS.forEach(function (prov) {
      var sel = $('model-' + prov.id), man = $('manual-' + prov.id);
      if (sel && sel.value) settings.models[prov.id] = sel.value;
      if (man) settings.manualModels[prov.id] = man.value.trim();
    });
    var tsel = $('model-gemini-typed'), tman = $('manual-gemini-typed');
    if (tsel && tsel.value) settings.typedModels.gemini = tsel.value;
    if (tman) settings.geminiTypedManual = tman.value.trim();
    if ($('voice')) settings.voice = $('voice').value;
    if ($('language')) settings.language = $('language').value;
  }
  function saveSettingsLocal() { collectFromDom(); persist(); refreshPicker(); }

  // ---- model picker + provider accordions ----------------------------------
  function refreshPicker() {
    var prov = P.providerById(currentProviderId());
    $('curProviderName').textContent = prov.name;
    $('curModeLabel').textContent = P.modeLabelOf(prov);
    $('curModelName').textContent =
      (prov.id === 'gemini' ? modelOf('gemini') + ' · كتابة: ' + typedModelOf('gemini')
                            : modelOf(prov.id)) || 'اختار موديل من الإعدادات';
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
      body.className = 'pbody';
      var name = document.createElement('span'); name.className = 'pname'; name.textContent = pr.name;
      var mode = document.createElement('span'); mode.className = 'pmode';
      mode.textContent = P.modeLabelOf(pr);
      var desc = document.createElement('span'); desc.className = 'pdesc'; desc.style.display = 'block';
      desc.textContent = pr.desc;
      var model = document.createElement('span'); model.className = 'pmodel'; model.style.display = 'block';
      model.textContent = pr.id === 'gemini'
        ? modelOf('gemini') + ' · ' + typedModelOf('gemini') : modelOf(pr.id);
      var status = document.createElement('span'); status.className = 'pstatus';
      status.textContent = 'الحالة: ' + P.providerStatusLabel(statusOf(pr.id), hasKey(pr.id));
      body.appendChild(name); body.appendChild(mode); body.appendChild(desc);
      body.appendChild(model); body.appendChild(status);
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
    refreshAttachGate();
  }
  function selectProvider(id, announce) {
    var wasLive = currentProviderId() === 'gemini';
    settings.provider = P.resolveProviderId(id);
    persist();
    if (wasLive && settings.provider !== 'gemini' && talking) stopTalking();
    $('picker').classList.remove('open');
    refreshPicker();
    if (announce) {
      var prov = P.providerById(settings.provider);
      bubble('النموذج المختار دلوقتي: ' + prov.name + ' — ' + P.modeLabelOf(prov) +
        ' (' + (prov.id === 'gemini' ? typedModelOf('gemini') : modelOf(prov.id)) + ')' +
        ' · الحالة: ' + P.providerStatusLabel(statusOf(prov.id), hasKey(prov.id)) +
        (hasKey(prov.id) ? '' : ' — لسه محتاج تحط مفتاحه في الإعدادات'), 'sys');
      setStatus(prov.id === 'gemini' ? 'جاهزة، دوس «ابدأ الكلام» أو اكتب تحت'
        : 'جاهزة، اكتب تحت والرد هيظهر ويتقال بصوت الجهاز');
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
    if (id === 'gemini') fillGeminiTypedSelect();
  }
  function fillGeminiTypedSelect() {
    var sel = $('model-gemini-typed');
    if (!sel) return;
    var models = settings.discovered.geminiTyped && settings.discovered.geminiTyped.length
      ? settings.discovered.geminiTyped
      : [P.providerById('gemini').defaultTypedModel];
    var keep = settings.typedModels.gemini || P.providerById('gemini').defaultTypedModel;
    sel.innerHTML = '';
    models.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
    if (models.indexOf(keep) !== -1) sel.value = keep;
    else if (models.length) { sel.value = models[0]; settings.typedModels.gemini = models[0]; }
  }
  function refreshKeyStates() {
    P.PROVIDERS.forEach(function (prov) {
      var el = $('keyState-' + prov.id);
      if (el) el.textContent = hasKey(prov.id) ? '— محفوظ مشفر ✅' : '— مش محفوظ';
      var mark = $('selMark-' + prov.id);
      if (mark) mark.textContent = prov.id === currentProviderId() ? ' ✓ المختار' : '';
      var st = $('status-' + prov.id);
      if (st) st.textContent = 'الحالة: ' +
        P.providerStatusLabel(statusOf(prov.id), hasKey(prov.id));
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
      sum.textContent = prov.name + ' ';
      var mode = document.createElement('span'); mode.className = 'pmode';
      mode.textContent = P.modeLabelOf(prov);
      var mark = document.createElement('span'); mark.id = 'selMark-' + prov.id;
      var desc = document.createElement('span'); desc.className = 'pdesc'; desc.textContent = prov.desc;
      sum.appendChild(mode); sum.appendChild(mark); sum.appendChild(desc);
      box.appendChild(sum);
      var st = document.createElement('p');
      st.className = 'pstatusLine'; st.id = 'status-' + prov.id;
      box.appendChild(st);
      if (prov.warn) {
        var w = document.createElement('p'); w.className = 'warn'; w.textContent = prov.warn;
        box.appendChild(w);
      }
      var fixed = document.createElement('p');
      fixed.className = 'hint';
      fixed.textContent = 'عنوان الخدمة ثابت: ' + prov.baseUrl;
      fixed.setAttribute('dir', 'ltr');
      box.appendChild(fixed);
      var label = document.createElement('label');
      label.textContent = 'مفتاح ' + prov.name + ' ';
      var state = document.createElement('span'); state.id = 'keyState-' + prov.id;
      label.appendChild(state);
      box.appendChild(label);
      var key = document.createElement('input');
      key.type = 'password'; key.id = 'key-' + prov.id;
      key.placeholder = 'الصق المفتاح مرة واحدة'; key.autocomplete = 'off';
      box.appendChild(key);
      var ml = document.createElement('label');
      ml.textContent = prov.id === 'gemini' ? 'موديل Gemini Live (الصوت الفوري)'
        : 'الموديل (من مفتاحك بعد اختبار الاتصال)';
      var sel = document.createElement('select'); sel.id = 'model-' + prov.id;
      var man = document.createElement('input');
      man.type = 'text'; man.id = 'manual-' + prov.id;
      man.placeholder = 'أو اكتب اسم موديل بنفسك (اختياري — بيسبق القائمة)';
      man.value = manualOf(prov.id);
      box.appendChild(ml); box.appendChild(sel); box.appendChild(man);
      if (prov.id === 'gemini') {
        var tl = document.createElement('label');
        tl.textContent = 'موديل الكتابة والصور والفيديو (بنفس المفتاح)';
        var tsel = document.createElement('select'); tsel.id = 'model-gemini-typed';
        var tman = document.createElement('input');
        tman.type = 'text'; tman.id = 'manual-gemini-typed';
        tman.placeholder = 'أو اكتب اسم موديل كتابة بنفسك (اختياري)';
        tman.value = settings.geminiTypedManual || '';
        box.appendChild(tl); box.appendChild(tsel); box.appendChild(tman);
      }
      var row = document.createElement('div'); row.className = 'row';
      [['هات مفتاح ' + prov.name, function () { if (bridge) bridge.openUrl(prov.keyUrl); }],
       ['اختبر الاتصال', function () { testProvider(prov.id); }],
       ['اختار ده ✓', function () { selectProvider(prov.id, true); }],
       ['امسح المفتاح', function () {
          if (bridge) bridge.clearKey(prov.id);
          delete settings.status[prov.id];
          persist();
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

  // List ALL Gemini models for the key (paginated, pageSize=200, header auth),
  // keep Live + typed/vision lists, persist and populate.
  function fetchGeminiLiveModels(key) {
    var all = [], token = '', pages = 0;
    function next() {
      return http('GET', P.modelsUrl(token), { 'x-goog-api-key': key }, '')
        .then(function (res) {
          if (res.error || res.status >= 400) {
            var e = new Error(P.formatProviderError('Gemini', res.status, res.error || res.body));
            e.name = 'LiveConnectionError'; e.isLive = true; e.status = res.status;
            throw e;
          }
          var data = JSON.parse(res.body);
          all = all.concat(data.models || []);
          token = data.nextPageToken || '';
          if (token && ++pages < 5) return next();
          settings.discovered.gemini = P.liveModelsFrom(all);
          settings.discovered.geminiTyped = P.geminiTypedModelsFrom(all);
          persist();
          fillModelSelect('gemini');
          refreshPicker();
          return settings.discovered.gemini;
        });
    }
    return next();
  }
  function authHeaders(prov, key) {
    if (prov.id === 'gemini') return {
      'content-type': 'application/json', 'x-goog-api-key': key };
    var h = { 'content-type': 'application/json', 'authorization': 'Bearer ' + key };
    if (prov.id === 'openrouter') h['x-title'] = 'Noni Live';
    return h;
  }
  // Test connection = fetch the model list with the user's own key, fill it,
  // and persist the honest status (✅ / ❌ + exact reason).
  function testProvider(id) {
    collectFromDom();
    var prov = P.providerById(id);
    var key = ($('key-' + id) && $('key-' + id).value.trim()) || keyOf(id);
    if (!key) {
      bubble('حط مفتاح ' + prov.name + ' الأول. الحالة: مفيش مفتاح', 'sys');
      refreshPicker();
      return Promise.resolve(false);
    }
    bubble('بختبر اتصال ' + prov.name + '…', 'sys');
    if (id === 'gemini') {
      return fetchGeminiLiveModels(key).then(function (models) {
        var typed = settings.discovered.geminiTyped || [];
        setStatusOf('gemini', 'ok', models.length + ' موديل Live و' + typed.length + ' موديل كتابة');
        bubble('اتصال Gemini شغال ✅ موديلات Live المتاحة لمفتاحك (' + models.length + '): ' +
          (models.length ? models.join('، ')
            : 'مفيش موديل Live ظاهر لمفتاحك — هيتجرب الاحتياطي، ولو فشل يبقى المفتاح أو الحد المجاني') +
          (typed.length ? ' — وموديلات الكتابة/الصور (' + typed.length + ') أولها: ' + typed[0] : ''), 'sys');
        return true;
      }).catch(function (err) {
        setStatusOf('gemini', 'fail', (err && err.message) || String(err));
        bubble('اختبار Gemini فشل ❌ ' + ((err && err.message) || err), 'sys');
        return false;
      });
    }
    var url = P.providerModelsUrl(prov);
    return http('GET', url, authHeaders(prov, key), '').then(function (res) {
      if (res.error || res.status >= 400) {
        var msg = P.formatProviderError(prov.name, res.status, res.error || res.body);
        setStatusOf(id, 'fail', msg);
        bubble('اختبار ' + prov.name + ' فشل ❌ ' + msg, 'sys');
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
      }
      setStatusOf(id, 'ok', models.length ? models.length + ' موديل متاح' : 'الاتصال شغال والقائمة فاضية');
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
  }
  bubble('أهلاً بيك في نوني لايف 💛 🎙 صوت فوري على Gemini، و✍ كتابة + صوت الجهاز على الباقي، من غير تنفيذ أوامر.', 'sys');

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
      u.lang = language() === 'en' ? 'en-US' : 'ar-EG';
      var voices = speechSynthesis.getVoices();
      var match = voices.filter(function (v) {
        return v.lang && v.lang.toLowerCase().indexOf(u.lang.slice(0, 2)) === 0;
      })[0];
      if (match) u.voice = match;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch (e) { /* text bubble already shown */ }
  }

  // ---- microphone capture (100ms batched PCM) ------------------------------
  var micStream = null, micCtx = null, micNode = null, micSource = null, micBatcher = null;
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
  // onChunk receives one base64 PCM16/16k chunk per 100ms (10/s, not 375/s).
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

      micBatcher = P.createPcmBatcher({
        inputRate: micCtx.sampleRate, batchMs: 100, onChunk: onChunk
      });
      function emit(floats) { micBatcher.push(floats); }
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
          URL.revokeObjectURL(url);
          micNode = new AudioWorkletNode(micCtx, 'noni-cap');
          micNode.port.onmessage = function (e) { emit(e.data); };
          micSource.connect(micNode);
        }).catch(function () {
          URL.revokeObjectURL(url);
          useFallback();
        });
      }
      useFallback();
      return null;
    });
  }
  function stopCapture() {
    // Flush the partial batch first so the last words still get sent.
    if (micBatcher) { try { micBatcher.flush(); } catch (e) {} micBatcher = null; }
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
      bubble('حط مفتاح Gemini الأول في الإعدادات. الحالة: مفيش مفتاح', 'sys');
      $('settings').classList.add('open');
      return Promise.reject(new Error('no key'));
    }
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
      ws.binaryType = 'arraybuffer'; // Gemini sends binary frames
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
        ws.send(JSON.stringify(P.setupMessage(models[index], $('voice').value, language())));
      };
      ws.onmessage = function (ev) {
        var handle = function (msg) {
          if (!msg) return;
          if (msg.setupComplete) {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              setStatusOf('gemini', 'ok', 'Live شغال على ' + models[index]);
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
    if (!session) return;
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
    stopCapture(); // flushes last 100ms batch before the socket closes
    stopPlayback();
    if (session) { try { session.ws.close(); } catch (e) {} session = null; }
    setStatus('جاهزة، دوس «ابدأ الكلام» أو اكتب تحت');
  }
  $('talkBtn').addEventListener('click', function () {
    if (talking) { stopTalking(); return; }
    if (currentProviderId() !== 'gemini') {
      bubble('🎙 الصوت الفوري على Gemini بس — اختار Gemini من قائمة النماذج أو اكتب تحت (✍ كتابة + صوت الجهاز).', 'sys');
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
      if (!(err && err.isMic)) setStatusOf('gemini', 'fail', text);
      bubble(text, 'sys');
      stopTalking();
      setStatus(text);
    });
  });

  // ---- attachments (الصور / مقاطع الفيديو / الملفات — no camera) ----------
  var attachment = null; // {kind,name,mime,size,dataBase64,textContent,thumbUrl}
  function clearAttachment() {
    if (attachment && attachment.thumbUrl) URL.revokeObjectURL(attachment.thumbUrl);
    attachment = null;
    $('attachBar').classList.remove('open');
    $('attachThumb').style.display = 'none';
    $('attachThumb').removeAttribute('src');
    $('attachName').textContent = '';
    $('attachWarn').textContent = '';
    $('fileInput').value = '';
  }
  // Honest gate label: can the currently selected provider/model take it?
  function refreshAttachGate() {
    if (!attachment) return;
    var id = currentProviderId();
    var gate = P.supportsAttachment(id, typedModelOf(id), attachment.kind);
    $('attachWarn').textContent = gate.ok
      ? (attachment.kind === 'video' ? 'هيتبعت لـGemini — المعالجة ممكن تاخد وقت.' : '')
      : '⚠ ' + gate.reason;
  }
  function showAttachment() {
    var icons = { image: '🖼', video: '🎬', text: '📄', pdf: '📄', audio: '🎵' };
    $('attachName').textContent = (icons[attachment.kind] || '📎') + ' ' + attachment.name +
      ' (' + Math.max(1, Math.round(attachment.size / 1024)) + 'KB)';
    if (attachment.kind === 'image' && attachment.thumbUrl) {
      $('attachThumb').src = attachment.thumbUrl;
      $('attachThumb').style.display = 'block';
    } else {
      $('attachThumb').style.display = 'none';
    }
    $('attachBar').classList.add('open');
    refreshAttachGate();
  }
  function readFileAs(file, mode) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('مش قادرة أقرأ الملف ده')); };
      if (mode === 'text') r.readAsText(file);
      else r.readAsDataURL(file);
    });
  }
  function handlePickedFile(file) {
    if (!file) return;
    var v = P.validateAttachment({ name: file.name, type: file.type, size: file.size });
    if (!v.ok) { bubble(v.error, 'sys'); return; }
    var att = { kind: v.kind, name: file.name, mime: file.type || '', size: file.size };
    if (v.kind === 'text') {
      readFileAs(file, 'text').then(function (text) {
        att.textContent = String(text).slice(0, P.TEXT_MAX_BYTES);
        attachment = att;
        showAttachment();
      }).catch(function (e) { bubble(e.message, 'sys'); });
      return;
    }
    readFileAs(file, 'data').then(function (dataUrl) {
      att.dataBase64 = String(dataUrl).split(',')[1] || '';
      if (!att.mime) {
        att.mime = { image: 'image/jpeg', video: 'video/mp4', pdf: 'application/pdf',
                     audio: 'audio/mpeg' }[v.kind] || 'application/octet-stream';
      }
      if (v.kind === 'audio') {
        // Transcribe first (Gemini), put the text in the box; then ANY typed
        // provider can answer it as plain text.
        transcribeAudio(att.mime, att.dataBase64, 'الملف الصوتي «' + att.name + '»');
        return;
      }
      if (v.kind === 'image') att.thumbUrl = URL.createObjectURL(file);
      attachment = att;
      showAttachment();
      var gate = P.supportsAttachment(currentProviderId(),
        typedModelOf(currentProviderId()), att.kind);
      if (!gate.ok) bubble('⚠ ' + gate.reason, 'sys');
    }).catch(function (e) { bubble(e.message, 'sys'); });
  }
  function pickWith(accept) {
    $('attachMenu').classList.remove('open');
    var input = $('fileInput');
    input.setAttribute('accept', accept);
    input.value = '';
    input.click();
  }
  $('attachBtn').addEventListener('click', function () {
    $('attachMenu').classList.toggle('open');
  });
  $('closeAttachMenu').addEventListener('click', function () {
    $('attachMenu').classList.remove('open');
  });
  $('attachImages').addEventListener('click', function () {
    pickWith('image/png,image/jpeg,image/webp,image/gif');
  });
  $('attachVideos').addEventListener('click', function () { pickWith('video/*'); });
  $('attachFiles').addEventListener('click', function () {
    pickWith('text/*,.txt,.md,.json,.csv,.log,application/pdf,.pdf,audio/*');
  });
  $('fileInput').addEventListener('change', function () {
    handlePickedFile($('fileInput').files && $('fileInput').files[0]);
  });
  $('attachRemove').addEventListener('click', clearAttachment);

  // ---- dictation 🎤 + audio transcription (Gemini, same key) ---------------
  var dictating = false, dictationChunks = [], dictationTimer = null;
  function transcribeAudio(mime, dataBase64, label) {
    var key = keyOf('gemini');
    if (!key) {
      bubble('الإملاء الصوتي وتفريغ الصوت محتاجين مفتاح Gemini محفوظ في الإعدادات — ' +
        'حطه الأول وبعدين جرب تاني. (باقي المزودين بيردوا على النص بعد التفريغ.)', 'sys');
      return Promise.resolve(null);
    }
    setStatus('بفرّغ الصوت لنص…');
    var url = P.chatUrl(P.providerById('gemini'), typedModelOf('gemini'));
    return http('POST', url, authHeaders(P.providerById('gemini'), key),
      P.transcriptionBody(mime, dataBase64, language())).then(function (res) {
      if (res.error || res.status >= 400) {
        bubble('تفريغ ' + label + ' فشل ❌ ' +
          P.formatProviderError('Gemini', res.status, res.error || res.body), 'sys');
        setStatus('جاهزة');
        return null;
      }
      var text = '';
      try { text = P.geminiText(JSON.parse(res.body)); } catch (e) {}
      if (!text) {
        bubble('تفريغ ' + label + ' رجع فاضي — مفيش كلام واضح في الصوت غالباً.', 'sys');
        setStatus('جاهزة');
        return null;
      }
      var box = $('textInput');
      box.value = (box.value.trim() ? box.value.trim() + ' ' : '') + text;
      box.focus();
      bubble('اتفرّغ ' + label + ' وحطيته في خانة الكتابة — راجعه ودوس «ابعت» بنفسك.', 'sys');
      setStatus('جاهزة');
      return text;
    });
  }
  function stopDictation(send) {
    if (!dictating) return;
    dictating = false;
    clearTimeout(dictationTimer);
    $('dictateBtn').classList.remove('on');
    $('dictateBtn').textContent = '🎤';
    stopCapture(); // flush appends the final chunk
    var chunks = dictationChunks;
    dictationChunks = [];
    if (!send) { setStatus('جاهزة'); return; }
    if (!chunks.length) {
      bubble('مفيش صوت اتسجل — دوس 🎤 واتكلم وبعدين دوسه تاني للإيقاف.', 'sys');
      setStatus('جاهزة');
      return;
    }
    transcribeAudio('audio/wav', P.pcmChunksToWavBase64(chunks, 16000), 'الإملاء');
  }
  $('dictateBtn').addEventListener('click', function () {
    if (dictating) { stopDictation(true); return; }
    if (talking) {
      bubble('اقفل الكلام الفوري الأول وبعدين استخدم الإملاء 🎤.', 'sys');
      return;
    }
    if (!keyOf('gemini')) {
      bubble('الإملاء الصوتي 🎤 محتاج مفتاح Gemini محفوظ في الإعدادات — حطه الأول.', 'sys');
      return;
    }
    saveSettingsLocal();
    dictating = true;
    dictationChunks = [];
    $('dictateBtn').classList.add('on');
    $('dictateBtn').textContent = '⏹';
    setStatus('بسجل الإملاء… اتكلم ودوس ⏹ لما تخلص', 'listening');
    startCapture(function (base64) { dictationChunks.push(base64); })
      .then(function () {
        dictationTimer = setTimeout(function () { stopDictation(true); }, 60000);
      })
      .catch(function (err) {
        dictating = false;
        $('dictateBtn').classList.remove('on');
        $('dictateBtn').textContent = '🎤';
        bubble(micErrorText(err), 'sys');
        setStatus('جاهزة');
      });
  });

  // ---- typed chat (request lock + history rollback) ------------------------
  var pending = false;
  function setPending(on) {
    pending = !!on;
    $('sendBtn').disabled = pending;
    $('attachBtn').disabled = pending;
    $('dictateBtn').disabled = pending && !dictating;
  }
  // One attempt on a typed provider (Gemini REST or OpenAI-compatible).
  function attemptTextProvider(id, att) {
    var prov = P.providerById(id);
    var key = keyOf(id);
    var model = typedModelOf(id);
    if (!key) {
      var e1 = new Error('حط مفتاح ' + prov.name + ' الأول في الإعدادات. الحالة: مفيش مفتاح');
      e1.noKey = true; return Promise.reject(e1);
    }
    if (!model) {
      var e2 = new Error('اختار موديل ' + prov.name + ' من الإعدادات (اختبر الاتصال عشان القائمة تتعبّى) أو اكتب اسم موديل يدوياً.');
      e2.noKey = true; return Promise.reject(e2);
    }
    if (att) {
      var gate = P.supportsAttachment(id, model, att.kind);
      if (!gate.ok) {
        var e3 = new Error(gate.reason);
        e3.noKey = true; e3.gate = true; return Promise.reject(e3);
      }
    }
    var url = P.chatUrl(prov, model);
    var body = id === 'gemini'
      ? P.geminiBody(history, { language: language(), attachment: att })
      : P.openAiBody(model, history, { language: language(), attachment: att });
    return http('POST', url, authHeaders(prov, key), body).then(function (res) {
      if (res.error || res.status >= 400) {
        var err = new Error(P.formatProviderError(prov.name, res.status, res.error || res.body));
        err.status = res.status;
        err.quota = P.isQuotaFailure(res.status, res.body);
        setStatusOf(id, 'fail', err.message);
        throw err;
      }
      var reply = '';
      try {
        var data = JSON.parse(res.body);
        reply = id === 'gemini' ? P.geminiText(data) : P.openAiText(data);
      } catch (e) {}
      if (!reply) {
        var empty = new Error(P.emptyReplyError(prov.name));
        setStatusOf(id, 'fail', empty.message);
        throw empty;
      }
      setStatusOf(id, 'ok', 'آخر رد مكتوب نجح على ' + model);
      return reply;
    });
  }
  function rollbackHistory(entry) {
    var i = history.lastIndexOf(entry);
    if (i !== -1) history.splice(i, 1);
  }
  function sendTyped() {
    if (pending) return; // request lock while a reply is in flight
    var text = $('textInput').value.trim();
    var att = attachment;
    if (!text && !att) return;
    if (!text && att) text = P.defaultAttachmentText(att.kind, language());
    saveSettingsLocal();
    var provider = currentProviderId();
    if (att) {
      var gate = P.supportsAttachment(provider, typedModelOf(provider), att.kind);
      if (!gate.ok) { bubble('⚠ ' + gate.reason, 'sys'); refreshAttachGate(); return; }
    }
    $('textInput').value = '';
    bubble(text + (att ? '\n📎 ' + P.attachmentPlaceholder(att) : ''), 'me');
    // History stores a placeholder, never base64.
    var entry = { role: 'user',
      content: text + (att ? ' ' + P.attachmentPlaceholder(att) : '') };
    history.push(entry);
    clearAttachment();

    // Live voice session open and nothing attached: speak the reply.
    if (provider === 'gemini' && !att &&
        session && session.ws.readyState === WebSocket.OPEN) {
      pendingNoniBubble = null;
      session.ws.send(JSON.stringify(P.textTurnMessage(text)));
      return;
    }
    setPending(true);
    setStatus(att && att.kind === 'video' ? 'ببعت الفيديو لـGemini — المعالجة ممكن تاخد وقت…'
      : 'بتفكر…');
    var chain = [provider].concat(
      settings.autoSwitch
        ? P.autoSwitchOrder(provider, hasKey, ['live', 'openai']) : []);
    tryTextChain(chain, att, entry, null);
  }
  // Manual by default: chain has one provider. Auto-switch ON: on failure
  // try the next provider that has a key (and can take the attachment).
  function tryTextChain(chain, att, entry, lastErr) {
    if (!chain.length) {
      rollbackHistory(entry);
      bubble(lastErr ? (lastErr.message || String(lastErr)) +
          (settings.autoSwitch ? ' — ومفيش مزود تاني له مفتاح محفوظ أجربه.' : '')
        : 'مفيش مزود متاح.', 'sys');
      setStatus('جاهزة');
      setPending(false);
      return;
    }
    var id = chain[0];
    var prov = P.providerById(id);
    attemptTextProvider(id, att).then(function (reply) {
      if (id !== currentProviderId()) {
        settings.provider = id;
        persist();
        refreshPicker();
        bubble('بدّلت تلقائياً إلى ' + prov.name + ' (' + typedModelOf(id) + ') ✅', 'sys');
      }
      bubble(reply, 'noni');
      history.push({ role: 'assistant', content: reply });
      speakDevice(reply);
      setStatus('جاهزة');
      setPending(false);
    }).catch(function (err) {
      if (settings.autoSwitch && chain.length > 1 && !err.noKey) {
        bubble(prov.name + ' فشل' + (err.quota ? ' (الحد خلص)' : '') +
          ' — بجرب ' + P.providerById(chain[1]).name + '…', 'sys');
        tryTextChain(chain.slice(1), att, entry, err);
      } else {
        rollbackHistory(entry);
        bubble(err.message || String(err), 'sys');
        setStatus('جاهزة');
        setPending(false);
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
    if (dictating) stopDictation(false);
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
      bubble('معاينة تقريبية بصوت الجهاز عشان مفيش مفتاح Gemini محفوظ.', 'sys');
      speakDevice(language() === 'en' ? 'Hello, I am Noni.' : 'أهلاً بيك، أنا نوني.');
      return;
    }
    bubble('بجرب الصوت المختار على Gemini Live…', 'sys');
    connectLive({
      preview: true,
      onReady: function (s) {
        pendingNoniBubble = null;
        s.ws.send(JSON.stringify(P.textTurnMessage(
          language() === 'en' ? 'Say in English: Hello, I am Noni, this is my voice.'
                              : 'قول بالعربي المصري: أهلاً بيك، أنا نوني، ده صوتي.')));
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

  // Android back button: close open sheet/menu first; native decides the rest.
  window.__handleBack = function () {
    if ($('attachMenu').classList.contains('open')) {
      $('attachMenu').classList.remove('open');
      return true;
    }
    if ($('picker').classList.contains('open')) {
      $('picker').classList.remove('open');
      return true;
    }
    if ($('settings').classList.contains('open')) {
      saveSettingsLocal();
      $('settings').classList.remove('open');
      return true;
    }
    return false;
  };

  restore();
})();
