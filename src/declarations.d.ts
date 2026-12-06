/// <reference types="vite/client" />
/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
import type { BmsApi } from './preload';

declare global {
  interface Window {
    bms: BmsApi;
  }
}
