import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from './shared/contracts/channels';
import type { IpcChannel, IpcResult } from './shared/contracts/ipc';

const allowed = new Set<string>(CHANNELS);

const api = {
  invoke<T = unknown>(
    channel: IpcChannel,
    payload?: unknown,
  ): Promise<IpcResult<T>> {
    if (!allowed.has(channel)) {
      return Promise.reject(new Error(`Channel not allowed: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
};

contextBridge.exposeInMainWorld('bms', api);

export type BmsApi = typeof api;
