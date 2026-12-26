import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserControlPlaneClient,
  BrowserHumanDecisionClient,
  BrowserLiveExecutionClient,
} from '../../../packages/loopback-transport/src/browser-client/index';
import { App } from './App';
import { applyThemePreference, readThemePreference } from './theme';
import './styles.css';

// Before the first render, so a chosen theme never flashes the system one.
applyThemePreference(readThemePreference());

const root = document.getElementById('root');
if (!root) throw new Error('Echoo Studio root element is missing');

createRoot(root).render(
  <StrictMode>
    <App
      client={new BrowserControlPlaneClient()}
      decisionClient={new BrowserHumanDecisionClient()}
      liveClient={new BrowserLiveExecutionClient()}
    />
  </StrictMode>,
);
