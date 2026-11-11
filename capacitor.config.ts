import type { CapacitorConfig } from '@capacitor/cli';

/**
 * The Android (and later iOS) app is a native shell around the live site, so
 * it has every feature the web app has the moment it ships, and gets fixes
 * without a store release. `mobile/www` is only the "can't connect" screen.
 *
 * Navigation is limited to Figbolt itself; a sign-in with Google, Microsoft,
 * Zoom or Stripe opens in the system browser, where the person's saved
 * logins are, and never inside the app's own web view.
 */
const config: CapacitorConfig = {
  appId: 'com.figbolt.app',
  appName: 'Figbolt',
  webDir: 'mobile/www',
  server: {
    url: 'https://figbolt.com/home',
    cleartext: false,
    allowNavigation: ['figbolt.com', '*.figbolt.com'],
    errorPath: 'index.html',
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#0b1030',
  },
  plugins: {
    SplashScreen: { launchShowDuration: 600, backgroundColor: '#0b1030', showSpinner: false },
  },
};

export default config;
