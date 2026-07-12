import type { CapacitorConfig } from '@capacitor/cli';
import type {} from '@capacitor/push-notifications';

const config: CapacitorConfig = {
  appId: 'com.voxgrid.app',
  appName: 'TarnVeil',
  webDir: 'dist',
  server: {
    // Отдаём страницу с https://localhost: getUserMedia (микрофон для голоса)
    // требует secure context, и так нет mixed-content при запросах к https-серверу.
    androidScheme: 'https'
  },
  plugins: {
    PushNotifications: {
      // Android normally displays notification payloads only while the app is
      // in the background. Ask the Capacitor plugin to show them in foreground too.
      presentationOptions: ['alert', 'sound']
    }
  }
};

export default config;
