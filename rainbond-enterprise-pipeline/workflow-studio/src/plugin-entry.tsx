import { createRoot } from 'react-dom/client';
import App from './App';
import css from './index.css?inline';
import { configurePluginRuntime } from './lib/plugin-request';

configurePluginRuntime({
  regionName: window.frameElement?.getAttribute('data-region-name') || undefined,
  enterpriseId: window.frameElement?.getAttribute('data-enterprise-id') || undefined,
});

document.documentElement.classList.add('pipeline-embedded');
const style = document.createElement('style');
style.textContent = css;
document.head.appendChild(style);
createRoot(document.getElementById('root')!).render(<App embedded />);
