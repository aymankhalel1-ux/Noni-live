package com.aymankhalil.nonilive;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.ValueCallback;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashSet;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Noni Live Android shell: a WebView served over an https app-assets origin
 * (secure context, so getUserMedia works), a native microphone permission
 * grant, Android-Keystore-encrypted API keys, and a small HTTP bridge so
 * Gemini REST / OpenAI-compatible calls avoid WebView CORS limits.
 * No command execution anywhere: chat only.
 */
public class MainActivity extends Activity {
    private static final int REQ_MIC = 42;
    private static final String KEY_ALIAS = "noni-live-keys";
    // The HTTP bridge may only call known provider hosts over https (SSRF
    // whitelist). Keep in sync with ALLOWED_HOSTS in protocol.js.
    private static final Set<String> ALLOWED_HOSTS = new HashSet<>(Arrays.asList(
            "generativelanguage.googleapis.com", "api.groq.com",
            "openrouter.ai", "api.mistral.ai", "api.cerebras.ai",
            "integrate.api.nvidia.com", "dashscope-intl.aliyuncs.com"));
    // "Get a key" pages the bridge may open externally. Sync with KEY_URL_HOSTS.
    private static final Set<String> KEY_URL_HOSTS = new HashSet<>(Arrays.asList(
            "aistudio.google.com", "console.groq.com", "openrouter.ai",
            "console.mistral.ai", "cloud.cerebras.ai", "build.nvidia.com",
            "modelstudio.console.alibabacloud.com"));
    // Request cap fits a 15MB video as base64 (~20MB) plus history; the
    // response cap is separate and much smaller.
    private static final int MAX_REQUEST_CHARS = 24 * 1024 * 1024;
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final int REQ_FILE = 43;
    private final ExecutorService httpExecutor = Executors.newFixedThreadPool(4);
    private WebView webView;
    private PermissionRequest pendingPermissionRequest;
    private ValueCallback<Uri[]> filePathCallback;
    private boolean micDialogShowing = false;
    // Native device voice: Android WebView has no speechSynthesis, so the
    // 🔊 read-aloud button and auto-read go through Android TextToSpeech.
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean ttsFailed = false;
    private final List<String[]> ttsPending = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);

        final WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (url.startsWith("https://appassets.androidplatform.net/")) return false;
                if (isAllowedKeyUrl(url)) openExternal(url);
                return true;
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean wantsAudio = false;
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsAudio = true;
                    }
                    if (!wantsAudio) {
                        request.deny();
                        return;
                    }
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                            == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    } else {
                        // Keep the WebView request alive while Android asks the
                        // user. Denying here was the 0.1.4 bug: getUserMedia
                        // failed before the native permission dialog finished.
                        if (pendingPermissionRequest != null) pendingPermissionRequest.deny();
                        pendingPermissionRequest = request;
                        showMicExplanation();
                    }
                });
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (pendingPermissionRequest == request) pendingPermissionRequest = null;
            }

            // <input type=file> (attach menu: images / videos / files).
            @Override
            public boolean onShowFileChooser(WebView view,
                                             ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                String[] accept = params.getAcceptTypes();
                if (accept != null && accept.length == 1 && !accept[0].isEmpty()) {
                    intent.setType(accept[0]);
                } else {
                    intent.setType("*/*");
                    if (accept != null && accept.length > 1) {
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, accept);
                    }
                }
                try {
                    startActivityForResult(
                            Intent.createChooser(intent, "اختر ملف"), REQ_FILE);
                } catch (Exception e) {
                    filePathCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");
        initTts();

        // Do not request the microphone at startup: ask with an Arabic
        // explanation on first use, then grant the waiting WebView request.
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");
    }


    private void initTts() {
        try {
            tts = new TextToSpeech(this, status -> {
                if (status == TextToSpeech.SUCCESS && tts != null) {
                    ttsReady = true;
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) { notifyTts("start", id, ""); }
                        @Override public void onDone(String id) { notifyTts("done", id, ""); }
                        @Override public void onError(String id) { notifyTts("error", id, "speak-error"); }
                        @Override public void onError(String id, int code) {
                            notifyTts("error", id, "speak-error-" + code);
                        }
                    });
                    notifyTts("ready", "", "");
                    List<String[]> queued;
                    synchronized (ttsPending) {
                        queued = new ArrayList<>(ttsPending);
                        ttsPending.clear();
                    }
                    for (String[] q : queued) speakNative(q[0], q[1], q[2], "1".equals(q[3]));
                } else {
                    ttsFailed = true;
                    synchronized (ttsPending) { ttsPending.clear(); }
                    notifyTts("error", "", "init-failed");
                }
            });
        } catch (Exception e) {
            ttsFailed = true;
        }
    }

    private void notifyTts(String type, String id, String error) {
        runOnUiThread(() -> {
            if (webAlive()) {
                webView.evaluateJavascript("window.__ttsEvent && window.__ttsEvent("
                        + JSONObject.quote(type) + "," + JSONObject.quote(id == null ? "" : id)
                        + "," + JSONObject.quote(error == null ? "" : error) + ")", null);
            }
        });
    }

    private Locale ttsLocale(String lang) {
        return lang != null && lang.toLowerCase(Locale.US).startsWith("en")
                ? Locale.US : new Locale("ar", "EG");
    }

    private int ttsLanguageResult(String lang) {
        if (!ttsReady || tts == null) return TextToSpeech.LANG_NOT_SUPPORTED;
        int r = tts.isLanguageAvailable(ttsLocale(lang));
        if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
            // Any Arabic variant counts when ar-EG specifically is absent.
            if (!"en".equals(lang == null ? "" : lang.substring(0, Math.min(2, lang.length())))) {
                int any = tts.isLanguageAvailable(new Locale("ar"));
                if (any != TextToSpeech.LANG_MISSING_DATA
                        && any != TextToSpeech.LANG_NOT_SUPPORTED) return any;
            }
        }
        return r;
    }

    private boolean speakNative(String text, String lang, String id, boolean flush) {
        if (text == null || text.trim().isEmpty()) return false;
        if (ttsFailed || tts == null) { notifyTts("error", id, "init-failed"); return false; }
        if (!ttsReady) {
            synchronized (ttsPending) {
                ttsPending.add(new String[]{text, lang, id, flush ? "1" : "0"});
            }
            return true;
        }
        int langResult = ttsLanguageResult(lang);
        if (langResult == TextToSpeech.LANG_MISSING_DATA
                || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
            notifyTts("error", id, langResult == TextToSpeech.LANG_MISSING_DATA
                    ? "lang-missing" : "lang-unsupported");
            return false;
        }
        Locale locale = ttsLocale(lang);
        if (tts.setLanguage(locale) < 0) tts.setLanguage(new Locale(locale.getLanguage()));
        int r = tts.speak(text, flush ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD,
                null, id);
        if (r == TextToSpeech.ERROR) { notifyTts("error", id, "speak-error"); return false; }
        return true;
    }

    private boolean webAlive() {
        return webView != null && !isFinishing() && !isDestroyed();
    }

    private void notifyMicResult(boolean granted) {
        if (webAlive()) {
            webView.evaluateJavascript(
                    "window.__micPermissionResult && window.__micPermissionResult(" + granted + ")", null);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_FILE || filePathCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK && data != null && data.getData() != null) {
            result = new Uri[]{data.getData()};
        }
        filePathCallback.onReceiveValue(result);
        filePathCallback = null;
    }

    private void showMicExplanation() {
        if (micDialogShowing) return;
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED) {
            if (pendingPermissionRequest != null) {
                pendingPermissionRequest.grant(
                        new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                pendingPermissionRequest = null;
            }
            notifyMicResult(true);
            return;
        }
        micDialogShowing = true;
        new AlertDialog.Builder(this)
                .setTitle("إذن الميكروفون")
                .setMessage("نوني لايف محتاجة الميكروفون عشان تسمعك وترد عليك صوت. "
                        + "دوس «اسمح» وبعدين اسمح بالإذن اللي هيظهر من الموبايل.")
                .setPositiveButton("اسمح", (dialog, which) -> {
                    micDialogShowing = false;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                })
                .setNegativeButton("مش دلوقتي", (dialog, which) -> {
                    micDialogShowing = false;
                    if (pendingPermissionRequest != null) {
                        pendingPermissionRequest.deny();
                        pendingPermissionRequest = null;
                    }
                    notifyMicResult(false);
                })
                .setOnCancelListener(dialog -> {
                    micDialogShowing = false;
                    if (pendingPermissionRequest != null) {
                        pendingPermissionRequest.deny();
                        pendingPermissionRequest = null;
                    }
                    notifyMicResult(false);
                })
                .show();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_MIC) return;
        boolean granted = grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        if (pendingPermissionRequest != null) {
            if (granted) {
                pendingPermissionRequest.grant(
                        new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingPermissionRequest.deny();
            }
            pendingPermissionRequest = null;
        }
        notifyMicResult(granted);
    }

    @Override
    public void onBackPressed() {
        // Back closes an open sheet/menu first (JS decides); otherwise the
        // task goes to background — «خروج» is the explicit exit.
        if (!webAlive()) {
            moveTaskToBack(true);
            return;
        }
        webView.evaluateJavascript(
                "window.__handleBack ? window.__handleBack() : false",
                value -> {
                    if (!"true".equals(value)) moveTaskToBack(true);
                });
    }

    @Override
    protected void onDestroy() {
        if (tts != null) {
            try { tts.stop(); } catch (Exception ignored) {}
            try { tts.shutdown(); } catch (Exception ignored) {}
            tts = null;
            ttsReady = false;
        }
        httpExecutor.shutdownNow();
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private boolean isAllowedKeyUrl(String url) {
        try {
            URL target = new URL(url);
            return "https".equalsIgnoreCase(target.getProtocol())
                    && KEY_URL_HOSTS.contains(target.getHost());
        } catch (Exception e) {
            return false;
        }
    }

    private void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {
        }
    }

    // ---- Keystore-encrypted key storage ------------------------------------
    private SecretKey secretKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build());
        return gen.generateKey();
    }

    private String encrypt(String plain) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, secretKey());
        byte[] iv = c.getIV();
        byte[] body = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":"
                + Base64.encodeToString(body, Base64.NO_WRAP);
    }

    private String decrypt(String stored) throws Exception {
        String[] parts = stored.split(":", 2);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, secretKey(),
                new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        return new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    public class Bridge {
        private boolean validKeyName(String name) {
            return name != null && name.matches("[a-z0-9_-]{1,32}");
        }

        private SharedPreferences prefs() {
            return getSharedPreferences("noni-live", MODE_PRIVATE);
        }

        @JavascriptInterface
        public boolean saveKey(String name, String value) {
            if (!validKeyName(name)) return false;
            try {
                if (value == null || value.trim().isEmpty()) {
                    prefs().edit().remove(name).apply();
                    return true;
                }
                prefs().edit().putString(name, encrypt(value.trim())).apply();
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public String getKey(String name) {
            if (!validKeyName(name)) return "";
            try {
                String stored = prefs().getString(name, null);
                return stored == null ? "" : decrypt(stored);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean hasKey(String name) {
            return validKeyName(name) && prefs().contains(name);
        }

        @JavascriptInterface
        public void clearKey(String name) {
            if (validKeyName(name)) prefs().edit().remove(name).apply();
        }

        @JavascriptInterface
        public void openUrl(String url) {
            // Only known "get a key" pages may be opened externally.
            if (!isAllowedKeyUrl(url)) return;
            runOnUiThread(() -> openExternal(url));
        }

        @JavascriptInterface
        public void requestMic() {
            runOnUiThread(() -> showMicExplanation());
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public boolean micGranted() {
            return checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                    == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public boolean ttsAvailable() {
            return tts != null && !ttsFailed;
        }

        @JavascriptInterface
        public String ttsStatus(String lang) {
            if (ttsFailed || tts == null) return "failed";
            if (!ttsReady) return "init";
            int r = ttsLanguageResult(lang);
            if (r == TextToSpeech.LANG_MISSING_DATA) return "lang-missing";
            if (r == TextToSpeech.LANG_NOT_SUPPORTED) return "lang-unsupported";
            return "ready";
        }

                @JavascriptInterface
        public boolean ttsLangAvailable(String lang) {
            if (!ttsReady || tts == null || ttsFailed) return false;
            int r = ttsLanguageResult(lang == null ? "ar-EG" : lang);
            return r != TextToSpeech.LANG_MISSING_DATA
                    && r != TextToSpeech.LANG_NOT_SUPPORTED;
        }

@JavascriptInterface
        public boolean ttsSpeak(String text, String lang, String utteranceId, boolean flush) {
            final String id = utteranceId == null ? "noni" : utteranceId;
            runOnUiThread(() -> speakNative(text, lang, id, flush));
            return tts != null && !ttsFailed;
        }

        @JavascriptInterface
        public void ttsStop() {
            synchronized (ttsPending) { ttsPending.clear(); }
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) {}
            }
        }

        @JavascriptInterface
        public void openTtsSettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent("com.android.settings.TTS_SETTINGS"));
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA));
                    } catch (Exception e2) {
                        try { startActivity(new Intent(Settings.ACTION_SETTINGS)); }
                        catch (Exception ignored) {}
                    }
                }
            });
        }

        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(() -> {
                if (android.os.Build.VERSION.SDK_INT >= 21) {
                    finishAndRemoveTask();
                } else {
                    finish();
                }
            });
        }

        /** HTTP bridge: callback receives JSON {status, body} or {error}. */
        @JavascriptInterface
        public void http(final String method, final String url, final String headersJson,
                         final String body, final String callbackId) {
            httpExecutor.execute(() -> {
                String result;
                try {
                    if (body != null && body.length() > MAX_REQUEST_CHARS) {
                        throw new IllegalArgumentException(
                                "request too large: " + body.length() + " chars");
                    }
                    URL target = new URL(url);
                    if (!"https".equalsIgnoreCase(target.getProtocol())
                            || !ALLOWED_HOSTS.contains(target.getHost())
                            || !("GET".equals(method) || "POST".equals(method))) {
                        throw new SecurityException("host not allowed: " + target.getHost());
                    }
                    HttpURLConnection conn = (HttpURLConnection) target.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod(method);
                    conn.setConnectTimeout(20000);
                    conn.setReadTimeout(60000);
                    JSONObject headers = new JSONObject(headersJson == null ? "{}" : headersJson);
                    Iterator<String> it = headers.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        conn.setRequestProperty(k, headers.getString(k));
                    }
                    if (body != null && !body.isEmpty()) {
                        conn.setDoOutput(true);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(body.getBytes(StandardCharsets.UTF_8));
                        }
                    }
                    int status = conn.getResponseCode();
                    InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    String responseBody = "";
                    if (in != null) {
                        try (InputStream stream = in) {
                            ByteArrayOutputStream out = new ByteArrayOutputStream();
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = stream.read(buf)) != -1) {
                                if (out.size() + n > MAX_RESPONSE_BYTES) {
                                    throw new IllegalStateException(
                                            "response too large (>2MB) from " + target.getHost());
                                }
                                out.write(buf, 0, n);
                            }
                            responseBody = out.toString(StandardCharsets.UTF_8.name());
                        }
                    }
                    result = new JSONObject().put("status", status).put("body", responseBody).toString();
                } catch (Exception e) {
                    try {
                        result = new JSONObject().put("error", String.valueOf(e.getMessage())).toString();
                    } catch (Exception e2) {
                        result = "{\"error\":\"unknown\"}";
                    }
                }
                final String payload = result;
                runOnUiThread(() -> {
                    if (webAlive()) {
                        webView.evaluateJavascript(
                                "window.__bridgeCallback(" + JSONObject.quote(callbackId) + ","
                                        + JSONObject.quote(payload) + ")", null);
                    }
                });
            });
        }
    }
}
