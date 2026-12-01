package ir.almas8.sakhteman;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    static final String HOST = "appassets.androidplatform.net";
    static final String BASE = "https://" + HOST + "/";
    static final int PICK = 41;
    WebView web;
    ValueCallback<Uri[]> pending;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Window w = getWindow();
        w.setStatusBarColor(0xFF0E5E6F);
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                String path = u.getPath();
                if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                try {
                    InputStream in = getAssets().open("www" + path);
                    WebResourceResponse res = new WebResourceResponse(mime(path), "utf-8", in);
                    java.util.HashMap<String, String> h = new java.util.HashMap<>();
                    h.put("Cache-Control", "no-cache");
                    res.setResponseHeaders(h);
                    return res;
                } catch (Exception e) {
                    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, null);
                }
            }

            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (pending != null) pending.onReceiveValue(null);
                pending = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(i, "انتخاب فایل پشتیبان"), PICK);
                } catch (Exception e) {
                    pending = null;
                    return false;
                }
                return true;
            }
        });
        // برنامه تک‌صفحه‌ای است؛ همیشه صفحه اصلی را باز کن (restoreState گاهی صفحه سفید می‌دهد)
        // اگر برنامه با لینک دعوت باز شده، کد دعوت به صفحه داده می‌شود (صفحه آن را از ?join= می‌خواند)
        String join = joinOf(getIntent());
        web.loadUrl(BASE + "index.html" + (join != null ? "?join=" + Uri.encode(join) : ""));
    }

    // کد دعوت از لینک https://qcsanatgostar-ai.github.io/modiriyat-shakhteman/?join=<bid>.<code>
    static String joinOf(Intent i) {
        if (i == null || !Intent.ACTION_VIEW.equals(i.getAction()) || i.getData() == null) return null;
        try {
            String j = i.getData().getQueryParameter("join");
            if (j != null && j.matches("[A-Za-z0-9._-]{1,200}")) return j;
        } catch (Exception ignored) {}
        return null;
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        String join = joinOf(i);
        if (join != null && web != null)
            web.evaluateJavascript("window.androidJoin&&androidJoin('" + join + "')", null);
    }

    static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".json")) return "application/json";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        if (req == PICK && pending != null) {
            Uri[] r = null;
            if (res == RESULT_OK && data != null && data.getData() != null) r = new Uri[]{data.getData()};
            pending.onReceiveValue(r);
            pending = null;
            return;
        }
        super.onActivityResult(req, res, data);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.removeJavascriptInterface("AndroidBridge");
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        // اول پنجره باز داخل برنامه بسته شود؛ اگر اطلاعات در حال ذخیره است، از برنامه خارج نشو
        web.evaluateJavascript("(window.androidBack?androidBack():'exit')", new ValueCallback<String>() {
            public void onReceiveValue(String v) {
                if (v != null && v.contains("handled")) return;
                if (web.canGoBack()) web.goBack();
                else MainActivity.super.onBackPressed();
            }
        });
    }

    class Bridge {
        @JavascriptInterface
        public void saveFile(final String name, final String data) {
            runOnUiThread(new Runnable() {
                public void run() { doSave(name, data); }
            });
        }

        // کپی متن (مثلاً لینک دعوت)؛ navigator.clipboard در WebView همیشه کار نمی‌کند
        @JavascriptInterface
        public void copy(final String text) {
            runOnUiThread(new Runnable() {
                public void run() {
                    ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("text", text == null ? "" : text));
                }
            });
        }

        // ارسال متن به برنامه‌های دیگر (واتس‌اپ، تلگرام، پیامک …)
        @JavascriptInterface
        public void share(final String text) {
            runOnUiThread(new Runnable() {
                public void run() {
                    try {
                        Intent i = new Intent(Intent.ACTION_SEND);
                        i.setType("text/plain");
                        i.putExtra(Intent.EXTRA_TEXT, text == null ? "" : text);
                        startActivity(Intent.createChooser(i, "ارسال لینک دعوت"));
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "برنامه‌ای برای ارسال پیدا نشد", Toast.LENGTH_LONG).show();
                    }
                }
            });
        }
    }

    String[] pendingSave;

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == 7 && pendingSave != null) {
            String[] ps = pendingSave; pendingSave = null;
            if (res.length > 0 && res[0] == 0) doSave(ps[0], ps[1]);
            else Toast.makeText(this, "برای ذخیره فایل، اجازه دسترسی به حافظه لازم است", Toast.LENGTH_LONG).show();
        }
    }

    void doSave(String name, String data) {
        if (Build.VERSION.SDK_INT < 29 && checkSelfPermission("android.permission.WRITE_EXTERNAL_STORAGE") != 0) {
            pendingSave = new String[]{name, data};
            requestPermissions(new String[]{"android.permission.WRITE_EXTERNAL_STORAGE"}, 7);
            return;
        }
        byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
        Uri shareUri = null;
        String where;
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver cr = getContentResolver();
                ContentValues cv = new ContentValues();
                cv.put("_display_name", name);
                cv.put("mime_type", "application/json");
                cv.put("relative_path", "Download/Sakhteman");
                Uri uri = cr.insert(Uri.parse("content://media/external/downloads"), cv);
                if (uri == null) throw new Exception("insert failed");
                OutputStream os = cr.openOutputStream(uri);
                os.write(bytes);
                os.close();
                shareUri = uri;
                where = "Download/Sakhteman";
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Sakhteman");
                dir.mkdirs();
                File f = new File(dir, name);
                FileOutputStream fo = new FileOutputStream(f);
                fo.write(bytes);
                fo.close();
                where = "Download/Sakhteman";
            }
        } catch (Exception e) {
            Toast.makeText(this, "ذخیره فایل انجام نشد: " + e.getMessage(), Toast.LENGTH_LONG).show();
            return;
        }
        Toast.makeText(this, "فایل پشتیبان در پوشه " + where + " ذخیره شد", Toast.LENGTH_LONG).show();
        if (shareUri != null) {
            try {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("application/json");
                i.putExtra(Intent.EXTRA_STREAM, shareUri);
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(i, "ارسال فایل پشتیبان (مثلاً به تلگرام)"));
            } catch (Exception ignored) {}
        }
    }
}
