import '@toeverything/theme/style.css';
import './ordin-base.css';

import { setupGlobal } from '@affine/env/global';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { OrdinShell } from './ordin/ordin-shell';

setupGlobal();

const container = document.getElementById('app');
if (container)
  createRoot(container).render(
    <StrictMode>
      <OrdinShell />
    </StrictMode>
  );
