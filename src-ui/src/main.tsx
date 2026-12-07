import React, { Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import { PetApp } from './pet/PetApp';

const PanelApp = React.lazy(() => import('./panel/PanelApp').then((m) => ({ default: m.PanelApp })));

const isPanelView = new URLSearchParams(window.location.search).get('view') === 'panel';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isPanelView ? (
      <Suspense fallback={<div style={{ color: '#e9d5ff', padding: 24 }}>控制面板加载中...</div>}>
        <PanelApp />
      </Suspense>
    ) : (
      <PetApp />
    )}
  </React.StrictMode>,
);
