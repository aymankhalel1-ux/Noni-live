// Noni Live Android UI: top model-version switcher + Gemini Live voice +
// typed/vision chat + read-aloud + attachments + dictation. Encrypted keys
// via AndroidBridge (Keystore). Chat only, no execution. Manual switching;
// provider auto-switch OFF by default, auto-read ON by default.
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
  // Read typed replies aloud with the device voice: ON by default (a typed
  // Groq reply with no sound and no button was the 0.1.8 complaint).
  if (typeof settings.autoRead !== 'boolean') settings.autoRead = true;
  // 0.1.9: gemini-2.5-flash is closed to new users. A saved (non-manual)
  // selection of it moves to the new default; the request chain still falls
  // back through the key's own list if that model is unavailable too.
  if (settings.typedModels.gemini === P.GEMINI_OLD_TYPED_DEFAULT &&
      !String(settings.geminiTypedManual || '').trim())
    settings.typedModels.gemini = P.GEMINI_TYPED_DEFAULT;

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

  // ---- top model-version switcher + provider accordions --------------------
  // The top button shows the current model name; tapping it opens the
  // versions of the SELECTED provider only (dynamic from the key's model
  // list + defaults, deduped), each with an Arabic description and ✓ on the
  // chosen one. One tap switches, persists and syncs the settings selects.
  // Provider switching itself lives in settings («اختار ده ✓»). Manual only:
  // provider auto-switch stays OFF unless the user turns it on.
  var pickerNoteText = '';
  function dedupeModels(list) {
    var seen = {}, out = [];
    (list || []).forEach(function (m) {
      m = String(m || '').replace(/^models\//, '').trim();
      if (!m || seen[m]) return;
      seen[m] = true;
      out.push(m);
    });
    return out;
  }
  function versionItem(providerId, model, selected, onPick) {
    var b = document.createElement('button');
    b.className = 'pickerItem' + (selected ? ' selected' : '');
    b.setAttribute('data-model', model);
    var check = document.createElement('span');
    check.className = 'check';
    check.textContent = selected ? '✓' : '';
    var body = document.createElement('span');
    body.className = 'pbody';
    var name = document.createElement('span'); name.className = 'pmodel';
    name.style.display = 'block'; name.style.fontSize = '14px';
    name.style.color = '#eaf2ff'; name.style.fontWeight = '700';
    name.textContent = model;
    var desc = document.createElement('span'); desc.className = 'pdesc';
    desc.style.display = 'block';
    desc.textContent = P.modelDescAr(providerId, model);
    body.appendChild(name); body.appendChild(desc);
    b.appendChild(check); b.appendChild(body);
    b.addEventListener('click', onPick);
    return b;
  }
  function pickerGroupTitle(text) {
    var h = document.createElement('div');
    h.className = 'pickerGroup';
    h.textContent = text;
    return h;
  }
  // kind: 'live' | 'typed' (Gemini) | 'model' (other providers).
  function switchVersion(kind, model) {
    var id = currentProviderId();
    if (kind === 'live') {
      settings.models.gemini = model;
      settings.manualModels.gemini = '';
      if ($('manual-gemini')) $('manual-gemini').value = '';
      if (talking) stopTalking();
    } else if (kind === 'typed') {
      settings.typedModels.gemini = model;
      settings.geminiTypedManual = '';
      if ($('manual-gemini-typed')) $('manual-gemini-typed').value = '';
    } else {
      settings.models[id] = model;
      settings.manualModels[id] = '';
      if ($('manual-' + id)) $('manual-' + id).value = '';
    }
    persist();
    fillModelSelect(id); // syncs the settings select(s) with the choice
    $('picker').classList.remove('open');
    refreshPicker();
    bubble('النسخة المختارة دلوقتي: ' + model + ' — ' +
      P.modelDescAr(id, model) + ' ✓ اتحفظت', 'sys');
  }
  function refreshPicker() {
    var prov = P.providerById(currentProviderId());
    $('curProviderName').textContent = prov.name;
    $('curModeLabel').textContent = P.modeLabelOf(prov);
    $('curModelName').textContent =
      (prov.id === 'gemini'
        ? '🎙 ' + modelOf('gemini') + ' · ✍ ' + typedModelOf('gemini')
        : modelOf(prov.id)) || 'اختار نسخة من الإعدادات';
    $('autoSwitch').checked = !!settings.autoSwitch;
    $('autoSwitchSettings').checked = !!settings.autoSwitch;
    if ($('autoReadSettings')) $('autoReadSettings').checked = !!settings.autoRead;
    $('pickerTitle').textContent = 'نسخ ' + prov.name;
    var discovered = settings.discovered[prov.id] || [];
    $('pickerNote').textContent = pickerNoteText ||
      ('الحالة: ' + P.providerStatusLabel(statusOf(prov.id), hasKey(prov.id)) +
       (!hasKey(prov.id) ? ' — حط مفتاح ' + prov.name + ' في الإعدادات عشان تظهر كل النسخ المتاحة لمفتاحك'
        : !discovered.length ? ' — دوس «اختبر الاتصال» في الإعدادات عشان تظهر كل النسخ المتاحة لمفتاحك، ودي النسخ الافتراضية دلوقتي'
        : ''));
    var list = $('pickerList');
    list.innerHTML = '';
    if (prov.id === 'gemini') {
      list.appendChild(pickerGroupTitle('🎙 نسخ الصوت الفوري Live'));
      dedupeModels([modelOf('gemini')].concat(discovered, P.LIVE_MODELS))
        .forEach(function (m) {
          list.appendChild(versionItem('gemini', m, m === modelOf('gemini'),
            function () { switchVersion('live', m); }));
        });
      list.appendChild(pickerGroupTitle('✍ نسخ الكتابة والصور والملفات'));
      dedupeModels([typedModelOf('gemini')]
          .concat(P.rankGeminiTypedModels(
            (settings.discovered.geminiTyped || []).concat(P.GEMINI_TYPED_FALLBACKS))))
        .forEach(function (m) {
          list.appendChild(versionItem('gemini', m, m === typedModelOf('gemini'),
            function () { switchVersion('typed', m); }));
        });
    } else {
      dedupeModels([modelOf(prov.id), prov.defaultModel].concat(discovered))
        .forEach(function (m) {
          list.appendChild(versionItem(prov.id, m, m === modelOf(prov.id),
            function () { switchVersion('model', m); }));
        });
    }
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
    var keep = settings.models[id] || prov.defaultModel;
    // Keep the switcher/settings choice in the list even when the key's
    // discovered list does not contain it yet, so collectFromDom() can never
    // silently overwrite a one-tap version switch.
    var models = dedupeModels([keep].concat(
      settings.discovered[id] && settings.discovered[id].length
        ? settings.discovered[id]
        : (id === 'gemini' ? P.LIVE_MODELS : [prov.defaultModel])));
    sel.innerHTML = '';
    models.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
    if (keep) { sel.value = keep; settings.models[id] = keep; }
    if (id === 'gemini') fillGeminiTypedSelect();
  }
  function fillGeminiTypedSelect() {
    var sel = $('model-gemini-typed');
    if (!sel) return;
    var keep = settings.typedModels.gemini || P.GEMINI_TYPED_DEFAULT;
    var models = dedupeModels([keep].concat(P.rankGeminiTypedModels(
      (settings.discovered.geminiTyped || []).concat(P.GEMINI_TYPED_FALLBACKS))));
    sel.innerHTML = '';
    models.forEach(function (m) {
      var o = document.createElement('option');
      o.value = m; o.textContent = m;
      sel.appendChild(o);
    });
    sel.value = keep;
    settings.typedModels.gemini = keep;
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
          settings.discovered.gemini = P.liveModelsFrom(all); settings.liveModelsAt = Date.now();
          settings.discovered.geminiTyped = P.geminiTypedModelsFrom(all);
          // Auto-pick a working typed model from the key's list when the
          // saved one is not offered to this key, or is the old default
          // closed to new users. A manual entry is respected (the request
          // chain falls back if it 404s).
          var typedList = settings.discovered.geminiTyped;
          if (typedList.length && !String(settings.geminiTypedManual || '').trim() &&
              (typedList.indexOf(settings.typedModels.gemini) === -1 ||
               settings.typedModels.gemini === P.GEMINI_OLD_TYPED_DEFAULT))
            settings.typedModels.gemini = typedList[0];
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
    return fetchProviderModels(id, key).then(function (models) {
      setStatusOf(id, 'ok', models.length ? models.length + ' موديل متاح' : 'الاتصال شغال والقائمة فاضية');
      bubble('اتصال ' + prov.name + ' شغال ✅' +
        (models.length ? ' الموديلات المتاحة لمفتاحك (' + models.length + '): ' +
          models.slice(0, 12).join('، ') + (models.length > 12 ? '…' : '')
          : ' بس قائمة الموديلات فاضية — اكتب اسم موديل يدوياً'), 'sys');
      return true;
    }).catch(function (err) {
      var msg = (err && err.message) || String(err);
      setStatusOf(id, 'fail', msg);
      bubble('اختبار ' + prov.name + ' فشل ❌ ' + msg, 'sys');
      return false;
    });
  }
  // Fetch a provider's model list with the user's key, persist + populate.
  // Throws an Error carrying the exact formatted provider error.
  function fetchProviderModels(id, key) {
    var prov = P.providerById(id);
    if (id === 'gemini') return fetchGeminiLiveModels(key);
    return http('GET', P.providerModelsUrl(prov), authHeaders(prov, key), '')
      .then(function (res) {
        if (res.error || res.status >= 400)
          throw new Error(P.formatProviderError(prov.name, res.status, res.error || res.body));
        var models = [];
        try { models = P.modelsFromResponse(prov, JSON.parse(res.body)); } catch (e) {}
        if (models.length) {
          settings.discovered[id] = models;
          if (!settings.models[id]) settings.models[id] = models[0];
          persist();
          fillModelSelect(id);
          refreshPicker();
        }
        return models;
      });
  }
  // Opening the version switcher with a saved key but no discovered list yet
  // fetches the versions for that key in the background and re-renders.
  var pickerFetching = false;
  function refreshVersionsFromKey() {
    var id = currentProviderId();
    var have = id === 'gemini'
      ? ((settings.discovered.gemini || []).length &&
         (settings.discovered.geminiTyped || []).length)
      : (settings.discovered[id] || []).length;
    if (have || pickerFetching || !hasKey(id)) return;
    pickerFetching = true;
    pickerNoteText = 'بجيب النسخ المتاحة لمفتاحك…';
    refreshPicker();
    fetchProviderModels(id, keyOf(id)).then(function () {
      pickerFetching = false;
      pickerNoteText = '';
      refreshPicker();
    }).catch(function (err) {
      pickerFetching = false;
      pickerNoteText = 'مش قادرة أجيب نسخ مفتاحك دلوقتي: ' +
        ((err && err.message) || err) + ' — ودي النسخ الافتراضية.';
      refreshPicker();
    });
  }
  function restore() {
    buildProviderSettings();
    if (settings.voice) $('voice').value = settings.voice;
    if (settings.language) $('language').value = settings.language;
    refreshPicker();
  }

  // ---- chat UI -------------------------------------------------------------
  // Every text reply bubble carries a 🔊 read-aloud button under the text
  // (device voice); while it speaks the button becomes ⏹ stop. The text
  // lives in its own span so streaming appends and history never include
  // the button label.
  function bubble(text, cls) {
    var d = document.createElement('div');
    d.className = 'bubble ' + cls;
    var span = document.createElement('span');
    span.className = 'bubbleText';
    span.textContent = text;
    d.appendChild(span);
    if (cls === 'noni') {
      var btn = document.createElement('button');
      btn.className = 'readBtn';
      btn.textContent = '🔊 اسمع الرد';
      btn.setAttribute('aria-label', 'اقرأ الرد بصوت الجهاز');
      btn.addEventListener('click', function () {
        speakReply(bubbleTextOf(d), btn);
      });
      d.appendChild(btn);
    }
    $('chat').appendChild(d);
    $('chat').scrollTop = $('chat').scrollHeight;
    return d;
  }
  function bubbleTextOf(d) {
    if (!d) return '';
    var span = d.querySelector ? d.querySelector('.bubbleText') : null;
    return span ? span.textContent : d.textContent;
  }
  function appendBubbleText(d, chunk) {
    if (!d) return;
    var span = d.querySelector ? d.querySelector('.bubbleText') : null;
    if (span) span.textContent += chunk;
    else d.textContent += chunk;
    if (!appendBubbleText._raf) appendBubbleText._raf = requestAnimationFrame(function () {
      appendBubbleText._raf = 0;
      var c = $('chat'); c.scrollTop = c.scrollHeight;
    });
  }
  function readBtnOf(d) {
    return d && d.querySelector ? d.querySelector('.readBtn') : null;
  }
  function setStatus(text, orbClass) {
    $('status').textContent = text;
    $('orb').className = orbClass || '';
  }
  bubble('أهلاً بيك في نوني لايف 💛 🎙 صوت فوري على Gemini، و✍ كتابة + صوت الجهاز على الباقي، من غير تنفيذ أوامر.', 'sys');

  // ---- audio playback (24kHz chunks) --------------------------------------
  var playCtx = null, nextPlayTime = 0, playSources = [], playEndedCb = null;
  /* عدّادات قياس الصوت (0.1.14) */
  var diag = { liveConnectMs: null, liveFirstAudioMs: null, liveTurnMs: null,
    liveUnderruns: 0, ttsFirstSoundMs: null, ttsGapsMs: [] };
  var diagConnectAt = 0, diagReadyAt = 0, diagLastVoiceAt = 0, diagTurnArmed = false;
  function renderDiag() { var el = $('diagText'); if (el) el.textContent = P.diagText(diag); }
  function ensurePlayCtx() {
    if (!playCtx) playCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 24000, latencyHint: 'interactive' });
    if (playCtx.state === 'suspended') playCtx.resume();
    return playCtx;
  }
  
  var ringNode=null,ringReady=false,ringActive=false,bargeCount=0;
  function ensureRing(){
    if(ringNode||ringReady==='loading')return; ringReady='loading';
    try{
      ensurePlayCtx();
      var code="class Ring extends AudioWorkletProcessor{constructor(){super();this.buf=new Float32Array(96000);this.r=0;this.w=0;this.n=0;"+
      "this.port.onmessage=e=>{if(e.data.clear){this.r=this.w=this.n=0;return;}const d=e.data.samples;"+
      "for(let i=0;i<d.length;i++){this.buf[this.w]=d[i];this.w=(this.w+1)%this.buf.length;if(this.n<this.buf.length)this.n++;else this.r=(this.r+1)%this.buf.length;}};}"+
      "process(i,o){const out=o[0][0];for(let k=0;k<out.length;k++){if(this.n>0){out[k]=this.buf[this.r];this.r=(this.r+1)%this.buf.length;this.n--;}else out[k]=0;}"+
      "if(this.n===0)this.port.postMessage({empty:true});return true}}registerProcessor('ring',Ring)";
      var url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
      playCtx.audioWorklet.addModule(url).then(function(){
        URL.revokeObjectURL(url);
        ringNode=new AudioWorkletNode(playCtx,'ring');ringNode.connect(playCtx.destination);
        ringNode.port.onmessage=function(){ringActive=false;};
        ringReady=true;
      }).catch(function(){ringReady=false;});
    }catch(e){ringReady=false;}
  }
  function bargeIn(level){
    if(ringActive||playSources.length){
      if(level>0.16){if(++bargeCount>=2){stopPlayback();bargeCount=0;}}
      else bargeCount=0;
    }
  }
function playPcm24k(base64, rate, opts) {
    opts = opts || {};
    var ctx = ensurePlayCtx();
    var floats = P.pcm16Base64ToFloat32(base64);
    if (opts.tts) floats = P.processTtsSamples(floats, rate || 24000).samples;
    if (!floats.length) return null;
    if (opts.live) {
      ensureRing();
      if (ringReady === true && ringNode) {
        ringActive = true; setStatus('بتتكلم…', 'speaking');
        ringNode.port.postMessage({ samples: floats }, [floats.buffer]);
        return { start: ctx.currentTime, end: ctx.currentTime + floats.length/24000, gapMs: null };
      }
    }
    var buffer = ctx.createBuffer(1, floats.length, rate || 24000);
    buffer.copyToChannel(floats, 0);
    var src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    var prevEnd = nextPlayTime, gapMs = null;
    if (opts.live) {
      if (diagReadyAt && diag.liveFirstAudioMs == null) {
        diag.liveFirstAudioMs = performance.now() - diagReadyAt; renderDiag();
      }
      if (diagTurnArmed && diagLastVoiceAt) {
        diag.liveTurnMs = performance.now() - diagLastVoiceAt;
        diagTurnArmed = false; renderDiag();
      }
      if (prevEnd && prevEnd < ctx.currentTime - 0.02 && playSources.length) { diag.liveUnderruns++; renderDiag(); }
    }
    var start = Math.max(ctx.currentTime + (P.PLAYBACK_LEAD_MS||10)/1000,
      nextPlayTime + (opts.joinGapMs && nextPlayTime > ctx.currentTime ? opts.joinGapMs/1000 : 0));
    if (opts.tts && prevEnd) gapMs = Math.max(0, (start - prevEnd) * 1000);
    src.start(start);
    nextPlayTime = start + buffer.duration;
    playSources.push(src);
    setStatus('بتتكلم…', 'speaking');
    src.onended = function () {
      playSources = playSources.filter(function (s) { return s !== src; });
      if (!playSources.length) { if (session) setStatus('بيسمعك دلوقتي، اتكلم', 'listening');
        if (playEndedCb) { var cb=playEndedCb; playEndedCb=null; cb(); } }
    };
    return { start: start, end: nextPlayTime, gapMs: gapMs };
  }
  function stopPlayback() {
    if (ringNode) ringNode.port.postMessage({ clear: true });
    ringActive = false;
    playSources.forEach(function (s) { try { s.stop(); } catch (e) {} });
    playSources = [];
    nextPlayTime = 0;
  }
  // ---- device-voice read-aloud (🔊 button + auto-read) ----------------------
  // Robust voice choice: exact ar-EG/en-US first, then any ar/en voice,
  // preferring on-device voices; refreshed on onvoiceschanged because
  // Android WebView often returns an empty list on first ask. Long replies
  // are spoken in sentence chunks (utterance length limits), and the
  // speaking bubble's button turns into ⏹ stop.
  var ttsVoices = [];
  var ttsBtn = null;        // button of the bubble currently being read
  var ttsQueue = [];        // remaining sentence chunks
  var ttsLang = 'ar-EG';
  var ttsWarned = false;
  var nativeTtsRemaining = 0;
  var nativeTtsSeq = 0;
  function hasNativeTts() {
    return !!(bridge && typeof bridge.ttsSpeak === 'function' &&
      typeof bridge.ttsStop === 'function' &&
      (typeof bridge.ttsAvailable !== 'function' || bridge.ttsAvailable()));
  }
  function ttsErrorBubble(code) {
    if (ttsWarned) return;
    ttsWarned = true;
    var guidance = code === 'lang-missing' || code === 'lang-unsupported'
      ? 'مفيش صوت عربي مثبّت على الموبايل. افتح إعدادات الموبايل ← إمكانية الوصول ← تحويل النص إلى كلام، وثبّت الصوت العربي أو اختار محرك صوت بيدعم العربي، وبعدين جرّب تاني.'
      : 'خدمة تحويل النص لكلام على الموبايل مش شغالة دلوقتي. افتح إعدادات الموبايل ← إمكانية الوصول ← تحويل النص إلى كلام واتأكد إن المحرك مفعّل، وبعدين جرّب تاني.';
    bubble('مش قادرة أقرأ الرد بصوت الجهاز. ' + guidance, 'sys');
  }
  // Native Android TextToSpeech callbacks (WebView has no speechSynthesis).
  var lastSpeakText = '', lastSpeakBtn = null, geminiTtsSeq = 0, geminiTtsWarned = false;
  window.__ttsEvent = function (type, id, error) {
    if (type === 'start') {
      if (ttsBtn) ttsBtn.textContent = '⏹ وقّف الصوت';
    } else if (type === 'done') {
      nativeTtsRemaining = Math.max(0, nativeTtsRemaining - 1);
      if (!nativeTtsRemaining) resetTtsBtn();
    } else if (type === 'error') {
      nativeTtsRemaining = 0;
      var btn = ttsBtn;
      resetTtsBtn();
      if ((error === 'lang-missing' || error === 'lang-unsupported') && lastSpeakText) {
        speakGeminiTts(lastSpeakText, btn); // no Arabic device voice -> Gemini voice
      } else ttsErrorBubble(error || '');
    }
  };
  function refreshTtsVoices() {
    try {
      if (window.speechSynthesis) ttsVoices = speechSynthesis.getVoices() || [];
    } catch (e) { ttsVoices = []; }
    return ttsVoices;
  }
  if (window.speechSynthesis) {
    refreshTtsVoices();
    try {
      speechSynthesis.onvoiceschanged = function () { refreshTtsVoices(); };
    } catch (e) {}
  }
  function pickTtsVoice(lang) {
    var voices = ttsVoices.length ? ttsVoices : refreshTtsVoices();
    var prefix = lang.slice(0, 2).toLowerCase();
    var exact = lang.toLowerCase();
    var tiers = [
      function (v) { return v.lang && v.lang.toLowerCase().replace('_', '-') === exact && v.localService; },
      function (v) { return v.lang && v.lang.toLowerCase().replace('_', '-') === exact; },
      function (v) { return v.lang && v.lang.toLowerCase().indexOf(prefix) === 0 && v.localService; },
      function (v) { return v.lang && v.lang.toLowerCase().indexOf(prefix) === 0; }
    ];
    for (var i = 0; i < tiers.length; i++) {
      var hit = voices.filter(tiers[i])[0];
      if (hit) return hit;
    }
    return null;
  }
  function ttsLangOf(text) {
    var arabic = (String(text).match(/[\u0600-\u06FF]/g) || []).length;
    var latin = (String(text).match(/[A-Za-z]/g) || []).length;
    if (arabic || latin) return arabic >= latin ? 'ar-EG' : 'en-US';
    return language() === 'en' ? 'en-US' : 'ar-EG';
  }
  function ttsChunks(text) {
    var clean = String(text || '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/[#`>_]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) return [];
    var parts = clean.match(/[^.!؟?\n]+[.!؟?]?/g) || [clean];
    var out = [], cur = '';
    parts.forEach(function (part) {
      part = part.trim();
      if (!part) return;
      while (part.length > 180) {
        if (cur) { out.push(cur); cur = ''; }
        out.push(part.slice(0, 180));
        part = part.slice(180);
      }
      if ((cur + ' ' + part).trim().length > 180) { out.push(cur); cur = part; }
      else cur = (cur + ' ' + part).trim();
    });
    if (cur) out.push(cur);
    return out;
  }
  function resetTtsBtn() {
    if (ttsBtn) ttsBtn.textContent = '🔊 اسمع الرد';
    ttsBtn = null;
    ttsQueue = [];
    nativeTtsRemaining = 0;
  }
  function stopSpeaking() {
    geminiTtsSeq++;
    try { if (bridge && bridge.ttsStop) bridge.ttsStop(); } catch (e) {}
    try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch (e) {}
    resetTtsBtn();
  }
  function speakNextChunk() {
    if (!ttsQueue.length) { resetTtsBtn(); return; }
    var u = new SpeechSynthesisUtterance(ttsQueue.shift());
    u.lang = ttsLang;
    var voice = pickTtsVoice(ttsLang);
    if (voice) u.voice = voice;
    u.onend = function () { if (ttsBtn || ttsQueue.length) speakNextChunk(); };
    u.onerror = function () { resetTtsBtn(); };
    speechSynthesis.speak(u);
  }
  // btn (optional) is the bubble's 🔊 button: tapping it again stops.
  function speakDevice(text, btn) {
    if (btn && btn === ttsBtn) { stopSpeaking(); return; }
    var chunks = ttsChunks(text);
    if (!chunks.length) return;
    ttsLang = ttsLangOf(text);
    if (hasNativeTts()) {
      stopSpeaking();
      ttsBtn = btn || null;
      if (ttsBtn) ttsBtn.textContent = '⏹ وقّف الصوت';
      nativeTtsRemaining = chunks.length;
      var seq = ++nativeTtsSeq;
      var ok = true;
      chunks.forEach(function (chunk, i) {
        try {
          if (!bridge.ttsSpeak(chunk, ttsLang, 'noni-' + seq + '-' + i, i === 0)) ok = false;
        } catch (e) { ok = false; }
      });
      if (!ok && !nativeTtsRemaining) { resetTtsBtn(); ttsErrorBubble('init-failed'); }
      return;
    }
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
      ttsErrorBubble('init-failed');
      return;
    }
    stopSpeaking();
    ttsQueue = chunks;
    ttsBtn = btn || null;
    if (ttsBtn) ttsBtn.textContent = '⏹ وقّف الصوت';
    // Voices may still be loading: ask once more, then speak either way —
    // the utterance lang alone lets the engine choose its Arabic/English voice.
    refreshTtsVoices();
    try { speakNextChunk(); } catch (e) { resetTtsBtn(); }
  }

  // Read-aloud with Gemini's own voice (same key) when the phone has no
  // Arabic device voice; native TTS stays the fallback.
  function nativeArabicAvailable() {
    try {
      if (bridge && typeof bridge.ttsStatus === 'function' &&
          bridge.ttsStatus('ar-EG') === 'init') return true; /* لسه بيجهز: ما نهربش لـGemini */
      return !!(bridge && typeof bridge.ttsLangAvailable === 'function' &&
        bridge.ttsLangAvailable('ar-EG'));
    } catch (e) { return false; }
  }
  function speakGeminiTts(text, btn) {
    var key = keyOf('gemini');
    if (!key) { ttsErrorBubble('lang-missing'); return; }
    stopSpeaking();
    var seq = ++geminiTtsSeq;
    ttsBtn = btn || null;
    if (ttsBtn) ttsBtn.textContent = '⏳ بيجهز الصوت…';
    var modelsP = settings.ttsModels && settings.ttsModels.length
      ? Promise.resolve(settings.ttsModels)
      : http('GET', P.modelsUrl(), { 'x-goog-api-key': key }, '').then(function (r) {
          var parsed = {}; try { parsed = JSON.parse((r && r.body) || '{}'); } catch (e) {}
          var models = P.ttsModelsFrom(parsed.models || []);
          settings.ttsModels = models; persist(); return models;
        }).catch(function () { return P.TTS_FALLBACK_MODELS; });
    function fetchChunk(models, chunkText) {
      var ordered = settings.ttsModelUsed
        ? [settings.ttsModelUsed].concat(models.filter(function(m){return m!==settings.ttsModelUsed;}))
        : models;
      var chain = Promise.reject(new Error('start'));
      ordered.slice(0, 5).forEach(function (model) {
        chain = chain.catch(function () {
          return http('POST',
            'https://generativelanguage.googleapis.com/v1beta/models/' +
              encodeURIComponent(model) + ':generateContent',
            { 'x-goog-api-key': key, 'content-type': 'application/json' },
            P.ttsBody(chunkText, ($('voice') && $('voice').value) || 'Aoede', 'ar')
          ).then(function (r) {
            var data = {}; try { data = JSON.parse((r && r.body) || '{}'); } catch (e) {}
            var audio = P.geminiAudioFrom(data);
            if (!audio) throw new Error(P.formatProviderError('Gemini',
              r && r.status, (r && (r.error || r.body)) || ''));
            if (settings.ttsModelUsed !== model) { settings.ttsModelUsed = model; persist(); }
            return audio;
          });
        });
      });
      return chain;
    }
    var ttsT0 = performance.now(); diag.ttsGapsMs = [];
    modelsP.then(function (models) {
      var chunks = P.splitSentences(text);
      var nextP = fetchChunk(models, chunks[0]);
      var step = function (i) {
        if (i >= chunks.length) { resetTtsBtn(); return Promise.resolve(); }
        return nextP.then(function (audio) {
          if (seq !== geminiTtsSeq) return;
          if (i + 1 < chunks.length) nextP = fetchChunk(models, chunks[i + 1]);
          if (ttsBtn) ttsBtn.textContent = '⏹ وقّف الصوت';
          /* جدولة فورية أول ما المقطع يوصل — مش انتظار نهاية اللي قبله */
          var sched = playPcm24k(audio.data, audio.sampleRate || 24000,
            { tts: true, joinGapMs: i ? P.TTS_JOIN_GAP_MS : 0 });
          if (sched) {
            if (i === 0) diag.ttsFirstSoundMs = (performance.now() - ttsT0) +
              Math.max(0, (sched.start - playCtx.currentTime) * 1000);
            else if (sched.gapMs != null) diag.ttsGapsMs.push(sched.gapMs);
            renderDiag();
          }
          if (i < chunks.length - 1) return step(i + 1);
          return new Promise(function (res) { playEndedCb = res; })
            .then(function () { return step(i + 1); });
        });
      };
      return step(0);
    }).catch(function (err) {
      if (seq !== geminiTtsSeq) return;
      resetTtsBtn();
      if (!geminiTtsWarned) {
        geminiTtsWarned = true;
        bubble('مش قادرة أقرأ الرد بصوت Gemini (' + String(err && err.message || err) +
          '). ثبّت الصوت العربي من إعدادات الموبايل ← إمكانية الوصول ← تحويل النص إلى كلام.', 'sys');
      }
    });
  }
  function speakReply(text, btn) {
    var clean = String(text || '').trim();
    if (!clean) return;
    if (btn && btn === ttsBtn) { geminiTtsSeq++; stopSpeaking(); stopPlayback(); return; }
    lastSpeakText = clean; lastSpeakBtn = btn || null;
    var arabic = /[\u0600-\u06FF]/.test(clean);
    if (arabic && keyOf('gemini') && !nativeArabicAvailable()) {
      speakGeminiTts(clean, btn);
      return;
    }
    speakDevice(clean, btn);
  }

  // ---- microphone capture (32ms batched PCM) -------------------------------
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
        { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } },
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
  // onChunk: one 32ms chunk (~31/s) — avg batching delay 16ms, battery sane.
  function startCapture(onChunk) {
    return getMic().then(function (stream) {
      micStream = stream;
      micCtx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      micSource = micCtx.createMediaStreamSource(stream);
      var analyser = micCtx.createAnalyser();
      analyser.fftSize = 512;
      micSource.connect(analyser);
      var levelData = new Float32Array(analyser.fftSize);
      var levelTimer = setInterval(function () {
        analyser.getFloatTimeDomainData(levelData);
        var lv = P.levelOf(levelData);
        if (lv > 0.12 && typeof talking !== 'undefined' && talking) {
          diagLastVoiceAt = performance.now(); diagTurnArmed = true;
        }
        if (typeof talking !== 'undefined' && talking) bargeIn(lv);
        $('level').style.width = Math.round(lv * 100) + '%';
      }, 90);
      micStream._levelTimer = levelTimer;

      micBatcher = P.createPcmBatcher({
        inputRate: micCtx.sampleRate, batchMs: P.LIVE_CHUNK_MS, onChunk: onChunk
      });
      function emit(floats) { micBatcher.push(floats); }
      var workletCode = 'class C extends AudioWorkletProcessor{constructor(){super();this.buf=[];this.n=0;'+
        'this.target=Math.round(sampleRate*32/1000);}process(i){var c=i[0]&&i[0][0];if(!c)return true;'+
        'this.buf.push(c.slice(0));this.n+=c.length;while(this.n>=this.target){'+
        'var m=new Float32Array(this.target),off=0;while(off<this.target){'+
        'var take=Math.min(this.buf[0].length,this.target-off);'+
        'm.set(this.buf[0].subarray(0,take),off);off+=take;'+
        'if(take===this.buf[0].length)this.buf.shift();else this.buf[0]=this.buf[0].subarray(take);}'+
        'this.n-=this.target;var ratio=sampleRate/16000,len=Math.floor(m.length/ratio);'+
        'var pcm=new Int16Array(len);for(var k=0;k<len;k++){var s=Math.floor(k*ratio),'+
        'e=Math.min(m.length,Math.floor((k+1)*ratio)),a=0;for(var j=s;j<e;j++)a+=m[j];'+
        'a/=Math.max(1,e-s);var v=Math.max(-1,Math.min(1,a));'+
        'pcm[k]=v<0?Math.round(v*32768):Math.round(v*32767);}'+
        'this.port.postMessage(pcm,[pcm.buffer]);}return true;}}registerProcessor("noni-cap",C);';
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
          micNode.port.onmessage = function (e) { onChunk(P.bytesToBase64(new Uint8Array(e.data.buffer))); };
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
    [manual].concat(settings.discovered.gemini || [], P.LIVE_MODELS, [settings.models.gemini])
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
    // No model-list fetch before connecting (that delayed every first talk):
    // connect with the cached/chosen model now, refresh the list in the
    // background for next time.
    ensurePlayCtx(); /* تجهيز التشغيل قبل أول رد */
    diagConnectAt = performance.now(); diagReadyAt = 0;
    var p = connectWithModel(key, opts, 0, null);
    p.then(function () {
      var fresh = settings.liveModelsAt && (Date.now()-settings.liveModelsAt < 24*3600*1000)
        && settings.discovered.gemini && settings.discovered.gemini.length;
      if (!fresh) fetchGeminiLiveModels(key).catch(function () { return null; });
    }, function () {});
    return p;
  }

  var resumeHandle=null;
  function connectWithModel(key, opts, index, lastClose, tier) {
    tier = tier || 'full';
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
      session = { ws: ws, modelIndex: index, preview: !!opts.preview, ready: false };
      var timer = setTimeout(function () {
        if (!settled) { try { ws.close(); } catch (e) {} }
      }, 20000);
      function fail(info) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (tier !== 'plain') {
          bubble('بجرب ' + models[index] + ' بإعداد أبسط…', 'sys');
          connectWithModel(key, opts, index, info, tier === 'full' ? 'safe' : 'plain').then(resolve, reject);
          return;
        }
        bubble('موديل ' + models[index] + ' فشل: ' +
          P.wsCloseAr(info && info.code, info && info.reason) + ' — بجرب اللي بعده…', 'sys');
        connectWithModel(key, opts, index + 1, info).then(resolve, reject);
      }
      ws.onopen = function () {
        ws.send(JSON.stringify(P.setupMessage(models[index], $('voice').value, language(), tier, resumeHandle)));
      };
      ws.onmessage = function (ev) {
        var handle = function (msg) {
          if (!msg) return;
          if (msg.setupComplete) {
            if (session && session.ws === ws) session.ready = true;
            diagReadyAt = performance.now();
            if (diagConnectAt) diag.liveConnectMs = diagReadyAt - diagConnectAt;
            renderDiag();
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
    if (msg.sessionResumptionUpdate && msg.sessionResumptionUpdate.newHandle)
      resumeHandle = msg.sessionResumptionUpdate.newHandle;
    if (msg.goAway && talking) {
      var oldWs = session.ws;
      connectLive({}).then(function(){ try{oldWs.close();}catch(e){} }, function(){});
      return;
    }
    var sc = msg.serverContent;
    if (!sc) return;
    if (sc.interrupted) stopPlayback();
    if (sc.inputTranscription && sc.inputTranscription.text) {
      if (!pendingUserBubble) pendingUserBubble = bubble('', 'me');
      appendBubbleText(pendingUserBubble, sc.inputTranscription.text);
    }
    if (sc.outputTranscription && sc.outputTranscription.text) {
      if (!pendingNoniBubble) pendingNoniBubble = bubble('', 'noni');
      appendBubbleText(pendingNoniBubble, sc.outputTranscription.text);
    }
    var parts = (sc.modelTurn && sc.modelTurn.parts) || [];
    parts.forEach(function (part) {
      if (part.inlineData && part.inlineData.data) playPcm24k(part.inlineData.data, 24000, { live: true });
      if (part.text) {
        if (!pendingNoniBubble) pendingNoniBubble = bubble('', 'noni');
        appendBubbleText(pendingNoniBubble, part.text);
      }
    });
    if (sc.turnComplete) {
      if (pendingUserBubble && bubbleTextOf(pendingUserBubble))
        history.push({ role: 'user', content: bubbleTextOf(pendingUserBubble) });
      if (pendingNoniBubble && bubbleTextOf(pendingNoniBubble))
        history.push({ role: 'assistant', content: bubbleTextOf(pendingNoniBubble) });
      history = history.slice(-12);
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
      bubble('🎙 الصوت الفوري على Gemini بس — اختار Gemini من الإعدادات («اختار ده ✓») أو اكتب تحت (✍ كتابة + صوت الجهاز).', 'sys');
      return;
    }
    saveSettingsLocal();
    talking = true;
    $('talkBtn').textContent = 'وقف الكلام';
    $('talkBtn').classList.add('on');
    setStatus('بفتح الميك والاتصال…', 'listening');
    // Mic and connection in parallel — neither waits for the other.
    Promise.all([
      startCapture(function (base64) {
        if (session && session.ws.readyState === WebSocket.OPEN) {
          session.ws.send(JSON.stringify(P.audioChunkMessage(base64)));
        }
      }),
      connectLive({})
    ]).catch(function (err) {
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
  // Image attached but the selected model is blind: switch this provider
  // to a vision model (from the key's list, else the known default) and
  // say so — never send an image to a model that cannot see it.
  function ensureVisionModel() {
    var id = currentProviderId();
    if (id === 'gemini' || P.supportsVision(id, typedModelOf(id))) return true;
    var vision = P.visionModelFor(id, settings.discovered[id] || []);
    if (!vision) return false;
    settings.models[id] = vision;
    settings.manualModels[id] = '';
    persist();
    buildProviderSettings();
    refreshPicker();
    bubble('📷 الموديل المختار ما بيشوفش صور، فبدّلت ' + P.providerById(id).name +
      ' لموديل رؤية: ' + vision, 'sys');
    return true;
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
      att.dataBase64 = P.cleanBase64(String(dataUrl).split(',').slice(1).join(','));
      if (v.kind === 'image') att.mime = P.normalizeImageMime(file.name, file.type);
      if (!att.mime) {
        att.mime = { image: 'image/jpeg', video: 'video/mp4', pdf: 'application/pdf',
                     audio: 'audio/mpeg' }[v.kind] || 'application/octet-stream';
      }
      if (!att.dataBase64) {
        bubble('مش قادرة أقرأ الصورة دي — جرّب صورة تانية بصيغة png أو jpg.', 'sys');
        return;
      }
      if (v.kind === 'audio') {
        // Transcribe first (Gemini), put the text in the box; then ANY typed
        // provider can answer it as plain text.
        transcribeAudio(att.mime, att.dataBase64, 'الملف الصوتي «' + att.name + '»');
        return;
      }
      if (v.kind === 'image') {
        try { att.thumbUrl = URL.createObjectURL(file); }
        catch (e) { att.thumbUrl = 'data:' + att.mime + ';base64,' + att.dataBase64; }
        ensureVisionModel();
      }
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

  // ---- Gemini typed request with working-model fallback (0.1.9) -----------
  // Typed chat, dictation, image, video and PDF all go through here: pick
  // from the key's own /models list, and on 404 / model-unavailable (e.g.
  // gemini-2.5-flash closed to new users) try the next ranked model instead
  // of failing. The model that works is persisted as the chosen typed model.
  // Auth/quota/bad-request errors stop immediately with the exact message.
  var geminiTypedListFetchedAt = 0;
  function ensureGeminiTypedList(key) {
    if ((settings.discovered.geminiTyped || []).length) return Promise.resolve();
    if (Date.now() - geminiTypedListFetchedAt < 5 * 60 * 1000)
      return Promise.resolve();
    geminiTypedListFetchedAt = Date.now();
    return fetchGeminiLiveModels(key).catch(function () { return null; });
  }
  function geminiTypedRequest(body) {
    var prov = P.providerById('gemini');
    var key = keyOf('gemini');
    return ensureGeminiTypedList(key).then(function () {
      var manual = String(settings.geminiTypedManual || '').trim()
        .replace(/^models\//, '');
      var current = typedModelOf('gemini');
      var discovered = settings.discovered.geminiTyped || [];
      // Auto-pick: a saved model the key does not offer is skipped up front
      // in favour of the best ranked model from the key's list.
      var start = (!manual && discovered.length &&
                   discovered.indexOf(current) === -1) ? discovered[0] : current;
      var chain = P.geminiTypedFallbackChain(start, discovered);
      var tried = [];
      function attempt(i, lastErr) {
        if (i >= chain.length) {
          var all = new Error('كل موديلات Gemini للكتابة اللي جربتها مش متاحة لمفتاحك (' +
            tried.join('، ') + '). ' +
            (lastErr ? lastErr.message : 'اتأكد من المفتاح والإنترنت.'));
          if (lastErr) { all.status = lastErr.status; all.quota = lastErr.quota; }
          throw all;
        }
        var model = chain[i];
        tried.push(model);
        return http('POST', P.chatUrl(prov, model), authHeaders(prov, key), body)
          .then(function (res) {
            if (res.error || res.status >= 400) {
              var err = new Error(P.formatProviderError(
                'Gemini', res.status, res.error || res.body));
              err.status = res.status;
              err.quota = P.isQuotaFailure(res.status, res.body);
              if (P.isModelUnavailableError(res.status, res.error || res.body))
                return attempt(i + 1, err);
              throw err;
            }
            var text = '';
            try { text = P.geminiText(JSON.parse(res.body)); } catch (e) {}
            if (model !== current) {
              settings.typedModels.gemini = model;
              if (manual && manual !== model) {
                settings.geminiTypedManual = '';
                if ($('manual-gemini-typed')) $('manual-gemini-typed').value = '';
              }
              persist();
              fillModelSelect('gemini');
              refreshPicker();
              bubble('موديل الكتابة ' + current + ' مش متاح لمفتاحك، ' +
                'بدّلت تلقائياً لـ' + model + ' وحفظته ✓', 'sys');
            }
            return { text: text, model: model };
          });
      }
      return attempt(0, null);
    });
  }

  // ---- dictation 🎤 + audio transcription (Gemini, same key) ---------------
  var dictating = false, dictationChunks = [], dictationTimer = null;
  var dictationPeak = 0, dictationStartedAt = 0, dictationTickTimer = null;
  var DICTATION_SILENCE_PEAK = 0.03; // same floor as the mic test's 🔴
  function transcribeAudio(mime, dataBase64, label) {
    var key = keyOf('gemini');
    if (!key) {
      bubble('الإملاء الصوتي وتفريغ الصوت محتاجين مفتاح Gemini محفوظ في الإعدادات — ' +
        'حطه الأول وبعدين جرب تاني. (باقي المزودين بيردوا على النص بعد التفريغ.)', 'sys');
      return Promise.resolve(null);
    }
    setStatus('بفرّغ الصوت لنص…');
    return geminiTypedRequest(
      P.transcriptionBody(mime, dataBase64, language())).then(function (r) {
      var text = r.text;
      if (!text) {
        bubble('تفريغ ' + label + ' رجع فاضي — مفيش كلام واضح في الصوت غالباً. ' +
          'قرّب الموبايل واتكلم بصوت واضح وجرب تاني.', 'sys');
        setStatus('جاهزة');
        return null;
      }
      // Insert into the writing box for review — never auto-sent.
      var box = $('textInput');
      box.value = (box.value.trim() ? box.value.trim() + ' ' : '') + text;
      box.focus();
      bubble('اتفرّغ ' + label + ' وحطيته في خانة الكتابة — راجعه ودوس «ابعت» بنفسك.', 'sys');
      setStatus('جاهزة');
      return text;
    }).catch(function (err) {
      bubble('تفريغ ' + label + ' فشل ❌ ' + ((err && err.message) || err), 'sys');
      setStatus('جاهزة');
      return null;
    });
  }
  function stopDictation(send) {
    if (!dictating) return;
    dictating = false;
    clearTimeout(dictationTimer);
    clearInterval(dictationTickTimer);
    dictationTickTimer = null;
    $('dictateBtn').classList.remove('on');
    $('dictateBtn').textContent = '🎤';
    stopCapture(); // flush appends the final chunk (and updates the peak)
    var chunks = dictationChunks;
    var peak = dictationPeak;
    dictationChunks = [];
    dictationPeak = 0;
    if (!send) { setStatus('جاهزة'); return; }
    if (!chunks.length || chunks.length < 3) {
      bubble('🔴 التسجيل قصير جداً أو مفيش صوت اتسجل — دوس 🎤 واتكلم جملة كاملة ' +
        'وبعدين دوس ⏹ وقّف. ما اتبعتش حاجة.', 'sys');
      setStatus('جاهزة');
      return;
    }
    if (peak < DICTATION_SILENCE_PEAK) {
      bubble('🔴 ما سمعتش صوت واضح في الإملاء — مستوى الصوت كان صمت/واطي جداً ' +
        '(أعلى مستوى وصل ' + Math.round(peak * 100) + '%). قرّب الموبايل من بُقك، ' +
        'اتأكد إن الميك مش مكتوم، واتكلم بصوت واضح ودوس 🎤 وجرب تاني. ما اتبعتش حاجة.', 'sys');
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
    dictationPeak = 0;
    $('dictateBtn').classList.add('on');
    $('dictateBtn').textContent = '⏹ وقّف';
    setStatus('🔴 بسجل الإملاء… اتكلم، وشريط مستوى الصوت بيتحرك مع صوتك، ودوس ⏹ وقّف لما تخلص', 'listening');
    startCapture(function (base64) {
      dictationChunks.push(base64);
      try {
        dictationPeak = Math.max(dictationPeak,
          P.levelOf(P.pcm16Base64ToFloat32(base64)));
      } catch (e) {}
    }).then(function () {
      dictationStartedAt = Date.now();
      dictationTimer = setTimeout(function () { stopDictation(true); }, 60000);
      dictationTickTimer = setInterval(function () {
        if (!dictating) return;
        var secs = Math.floor((Date.now() - dictationStartedAt) / 1000);
        setStatus('🔴 بسجل الإملاء… ' + secs + ' ثانية — اتكلم ودوس ⏹ وقّف لما تخلص ' +
          '(أعلى مستوى صوت: ' + Math.round(dictationPeak * 100) + '%)', 'listening');
      }, 500);
    }).catch(function (err) {
      dictating = false;
      clearInterval(dictationTickTimer);
      dictationTickTimer = null;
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
    if (id === 'gemini') {
      // Typed/image/video/PDF: working-model chain from the key's list.
      return geminiTypedRequest(
        P.geminiBody(history, { language: language(), attachment: att })
      ).then(function (r) {
        if (!r.text) {
          var emptyG = new Error(P.emptyReplyError('Gemini'));
          setStatusOf(id, 'fail', emptyG.message);
          throw emptyG;
        }
        setStatusOf(id, 'ok', 'آخر رد مكتوب نجح على ' + r.model);
        return r.text;
      }).catch(function (err) {
        setStatusOf(id, 'fail', (err && err.message) || String(err));
        throw err;
      });
    }
    var url = P.chatUrl(prov, model);
    var body = P.openAiBody(model, history, { language: language(), attachment: att });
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
        reply = P.openAiText(data);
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
    if (att && att.kind === 'image') ensureVisionModel();
    if (att) {
      var gate = P.supportsAttachment(provider, typedModelOf(provider), att.kind);
      if (!gate.ok) { bubble('⚠ ' + gate.reason, 'sys'); refreshAttachGate(); return; }
    }
    $('textInput').value = '';
    bubble(text + (att ? '\n📎 ' + P.attachmentPlaceholder(att) : ''), 'me');
    // History stores a placeholder, never base64.
    var entry = { role: 'user',
      content: text + (att ? ' ' + P.attachmentPlaceholder(att) : '') };
    history.push(entry); history = history.slice(-12);
    clearAttachment();

    // Live voice session open and nothing attached: speak the reply.
    if (provider === 'gemini' && !att &&
        session && session.ready && session.ws.readyState === WebSocket.OPEN) {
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
      var replyBubble = bubble(reply, 'noni');
      history.push({ role: 'assistant', content: reply }); history = history.slice(-12);
      // Auto-read typed replies with the device voice (ON by default);
      // the 🔊 button under the bubble replays/stops either way.
      if (settings.autoRead) speakReply(reply, readBtnOf(replyBubble));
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
    collectFromDom(); persist(); pickerNoteText = ''; refreshPicker();
    $('picker').classList.add('open');
    $('picker').scrollTop = 0;
    refreshVersionsFromKey();
  });
  $('closePicker').addEventListener('click', function () {
    $('picker').classList.remove('open');
  });
  $('autoSwitch').addEventListener('change', function () { setAutoSwitch($('autoSwitch').checked); });
  $('autoSwitchSettings').addEventListener('change', function () {
    setAutoSwitch($('autoSwitchSettings').checked);
  });
  $('autoReadSettings').addEventListener('change', function () {
    settings.autoRead = !!$('autoReadSettings').checked;
    persist();
    if (!settings.autoRead) stopSpeaking();
    bubble(settings.autoRead
      ? '🔊 القراءة التلقائية اشتغلت: كل رد مكتوب هيتقال بصوت الجهاز.'
      : 'القراءة التلقائية اتقفلت: الردود هتظهر مكتوبة، وزرار 🔊 تحت كل رد يشغّلها وقت ما تحب.', 'sys');
  });
  $('settingsBtn').addEventListener('click', function () {
    $('settings').classList.toggle('open');
    $('settings').scrollTop = 0;
    refreshPicker();
    renderDiag();
  });
  var diagCopyBtn = $('diagCopyBtn');
  if (diagCopyBtn) diagCopyBtn.addEventListener('click', function () {
    renderDiag();
    var done = function () { diagCopyBtn.textContent = 'اتنسخت ✅';
      setTimeout(function () { diagCopyBtn.textContent = 'انسخ أرقام القياس'; }, 2000); };
    if (navigator.clipboard && navigator.clipboard.writeText)
      navigator.clipboard.writeText(P.diagText(diag)).then(done, function () {
        diagCopyBtn.textContent = 'انسخ النص اللي فوق يدوياً'; });
    else diagCopyBtn.textContent = 'انسخ النص اللي فوق يدوياً';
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
    stopSpeaking();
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
    // The version switcher closes first, then the attach menu, then settings.
    if ($('picker').classList.contains('open')) {
      $('picker').classList.remove('open');
      return true;
    }
    if ($('attachMenu').classList.contains('open')) {
      $('attachMenu').classList.remove('open');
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
