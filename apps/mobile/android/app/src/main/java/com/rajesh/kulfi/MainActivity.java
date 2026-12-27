package com.rajesh.kulfi;

import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PrinterPlugin.class);
        super.onCreate(savedInstanceState);
        // Pages come from inside the app; only the shop's data goes to the server.
        getBridge().setWebViewClient(
            new BridgeWebViewClient(getBridge()) {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    String path = request.getUrl().getPath();
                    if (path != null && (path.startsWith("/api/") || path.startsWith("/health"))) return null;
                    return super.shouldInterceptRequest(view, request);
                }
            }
        );
        // Back goes to the previous page; on the first page it leaves the app running behind.
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView web = getBridge().getWebView();
                    if (web.canGoBack()) web.goBack();
                    else moveTaskToBack(true);
                }
            }
        );
    }

    // Android writes the sign-in to the phone only now and then; an app closed
    // right after signing in would otherwise ask for it again.
    @Override
    public void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }
}
