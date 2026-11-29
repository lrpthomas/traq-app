package com.traq.app;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import android.net.Uri;
import android.os.Bundle;
import android.os.Build;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import java.util.Map;
import java.util.List;
import java.util.Arrays;

public class MainActivity extends BridgeActivity {
    // Next exports one HTML file per page. Capacitor's SPA fallback otherwise
    // serves the assessment list for every extensionless cold navigation.
    private static final List<String> EXPORTED_PAGES = Arrays.asList(
        "/assessment/new", "/assessment/edit", "/auth/callback", "/login",
        "/reset-password", "/settings", "/signup", "/team/settings", "/_not-found"
    );

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        if (bridge == null) return;
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                String path = url.getPath();
                String page = path != null && path.endsWith("/") ? path.substring(0, path.length() - 1) : path;
                if (request.isForMainFrame() && "GET".equals(request.getMethod())
                    && "https".equals(url.getScheme()) && "localhost".equals(url.getHost())
                    && EXPORTED_PAGES.contains(page)) {
                    Uri assetUrl = url.buildUpon().path(page + "/index.html").build();
                    return super.shouldInterceptRequest(view, new WebResourceRequest() {
                        @Override public Uri getUrl() { return assetUrl; }
                        @Override public boolean isForMainFrame() { return request.isForMainFrame(); }
                        @Override public boolean isRedirect() {
                            return Build.VERSION.SDK_INT >= 24 && request.isRedirect();
                        }
                        @Override public boolean hasGesture() { return request.hasGesture(); }
                        @Override public String getMethod() { return request.getMethod(); }
                        @Override public Map<String, String> getRequestHeaders() { return request.getRequestHeaders(); }
                    });
                }
                return super.shouldInterceptRequest(view, request);
            }
        });
    }
}
