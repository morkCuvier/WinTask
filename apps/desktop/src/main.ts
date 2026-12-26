import { createApp } from 'vue';
import { createPinia } from 'pinia';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import './styles/tokens.css';
import './styles/base.css';
import App from './App.vue';
import { initApiBaseUrl } from './api/client';

async function bootstrap(): Promise<void> {
  // 单一来源：先向 Rust 取 settings.apiBaseUrl，再挂载视图。
  try {
    await initApiBaseUrl();
  } catch (err) {
    console.error('初始化 API 基址失败', err);
  }

  const app = createApp(App);
  app.config.errorHandler = (err, _instance, info) => {
    console.error(`[WinTask] ${info}`, err);
  };
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[WinTask] unhandledrejection', event.reason);
  });

  app.use(createPinia()).use(ElementPlus).mount('#app');
}

void bootstrap();
