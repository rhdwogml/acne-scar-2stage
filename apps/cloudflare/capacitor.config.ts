import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'dev.pogoo.painkiller',
  appName: '패인킬러',
  webDir: 'dist-android',
  server: {
    hostname: 'localhost',
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    minWebViewVersion: 91,
  },
};

export default config;
