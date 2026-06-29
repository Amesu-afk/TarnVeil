import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.voxgrid.app',
  appName: 'TarnVeil',
  webDir: 'dist',
  server: {
    // Отдаём страницу с https://localhost: getUserMedia (микрофон для голоса)
    // требует secure context, и так нет mixed-content при запросах к https-серверу.
    androidScheme: 'https'
  }
};

export default config;
