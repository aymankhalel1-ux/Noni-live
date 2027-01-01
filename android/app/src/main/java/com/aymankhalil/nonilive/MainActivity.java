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
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Noni Live Android shell: a WebView served over an https app-assets origin
 * (secure context, so getUserMedia works), a native microphone permission
 * grant, Android-Keystore-encrypted API keys, and a small HTTP bridge so
 * Claude / OpenAI-compatible calls avoid WebView CORS limits.
 * No command execution anywhere: chat only.
 */
public class MainActivity extends Activity {
    private static final int REQ_MIC = 42;
    private static final String KEY_ALIAS = "noni-live-keys";
    // 0.1.7: the HTTP bridge may only call known provider hosts over https.
    // Keep in sync with ALLOWED_HOSTS in protocol.js.
    private static final Set<String> ALLOWED_HOSTS = new HashSet<>(Arrays.asList(
            "generativelanguage.googleapis.com", "api.anthropic.com", "api.openai.com",
            "api.groq.com", "openrouter.ai", "api.deepseek.com", "api.mistral.ai",
            "api.cerebras.ai", "integrate.api.nvidia.com", "models.github.ai",
            "dashscope-intl.aliyuncs.com"));
    private WebView webView;
    private PermissionRequest pendingPermissionRequest;
    private boolean micDialogShowing = false;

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
                openExternal(url);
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
        });

        webView.addJavascriptInterface(new Bridge(), "AndroidBridge");

        // Do not request the microphone at startup: ask with an Arabic
        // explanation on first use, then grant the waiting WebView request.
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html");
    }


    private void notifyMicResult(boolean granted) {
        if (webView != null) {
            webView.evaluateJavascript(
                    "window.__micPermissionResult && window.__micPermissionResult(" + granted + ")", null);
        }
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
        // Back stops nothing silently: the in-app «خروج» button exits.
        moveTaskToBack(true);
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
            if (url == null || !url.startsWith("https://")) return;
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
        public void exitApp() {
            runOnUiThread(() -> {
                finishAndRemoveTask();
                System.exit(0);
            });
        }

        /** HTTP bridge: callback receives JSON {status, body} or {error}. */
        @JavascriptInterface
        public void http(final String method, final String url, final String headersJson,
                         final String body, final String callbackId) {
            new Thread(() -> {
                String result;
                try {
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
                    StringBuilder sb = new StringBuilder();
                    if (in != null) {
                        try (BufferedReader br = new BufferedReader(
                                new InputStreamReader(in, StandardCharsets.UTF_8))) {
                            String line;
                            while ((line = br.readLine()) != null) sb.append(line);
                        }
                    }
                    result = new JSONObject().put("status", status).put("body", sb.toString()).toString();
                } catch (Exception e) {
                    try {
                        result = new JSONObject().put("error", String.valueOf(e.getMessage())).toString();
                    } catch (Exception e2) {
                        result = "{\"error\":\"unknown\"}";
                    }
                }
                final String payload = result;
                runOnUiThread(() -> webView.evaluateJavascript(
                        "window.__bridgeCallback(" + JSONObject.quote(callbackId) + ","
                                + JSONObject.quote(payload) + ")", null));
            }).start();
        }
    }
}
