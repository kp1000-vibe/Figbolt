package com.figbolt.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebView;

import com.getcapacitor.BridgeActivity;

import java.io.UnsupportedEncodingException;
import java.net.URLEncoder;

/**
 * The native shell around figbolt.com, plus the two things a website cannot do
 * on a phone:
 *
 *   - "Share to Figbolt": text shared from email, messages, notes or the
 *     browser opens the Add to Figbolt page with that text, ready to be saved
 *     as a memo and filed under a customer
 *   - home-screen shortcuts (res/xml/shortcuts.xml): voice memo, Ask Bolt,
 *     approvals
 *
 * Only figbolt.com pages are ever opened from an intent: a shortcut or share
 * can choose which Figbolt page, never send the app to another site.
 */
public class MainActivity extends BridgeActivity {

    static final String ORIGIN = "https://figbolt.com";
    /** Long shares are trimmed; the page shows the text for checking anyway. */
    static final int MAX_SHARED_CHARS = 4000;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        open(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        open(intent);
    }

    private void open(Intent intent) {
        final String url = targetFor(intent);
        if (url == null || bridge == null) return;
        final WebView view = bridge.getWebView();
        if (view == null) return;
        // After the bridge's own first load has been queued, so this wins.
        view.post(() -> view.loadUrl(url));
    }

    /** The Figbolt page an incoming intent should open, or null to leave the app as it is. */
    static String targetFor(Intent intent) {
        if (intent == null || intent.getAction() == null) return null;
        String action = intent.getAction();

        if (Intent.ACTION_SEND.equals(action) && "text/plain".equals(intent.getType())) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if ((text == null || text.trim().isEmpty()) && (subject == null || subject.trim().isEmpty())) return null;
            StringBuilder url = new StringBuilder(ORIGIN).append("/share?");
            if (subject != null && !subject.trim().isEmpty()) url.append("title=").append(encode(subject, 300)).append('&');
            if (text != null) url.append("text=").append(encode(text, MAX_SHARED_CHARS));
            return url.toString();
        }

        if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null && "https".equals(data.getScheme()) && "figbolt.com".equals(data.getHost())) {
                return data.toString();
            }
        }
        return null;
    }

    private static String encode(String value, int max) {
        String trimmed = value.length() > max ? value.substring(0, max) : value;
        try {
            return URLEncoder.encode(trimmed, "UTF-8");
        } catch (UnsupportedEncodingException e) {
            return "";
        }
    }
}
