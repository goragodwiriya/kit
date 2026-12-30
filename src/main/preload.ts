/** The only way from the window to the rest of the program */
import {contextBridge, ipcRenderer} from 'electron';
import type {Bridge, News} from '../shared/types.ts';

const bridge: Bridge = {
  call: async (action, body) => {
    const answer = await ipcRenderer.invoke('call', action, body);
    if ('error' in answer) throw new Error(answer.error);
    return answer.value;
  },
  listen: hear => {
    ipcRenderer.on('news', (_, news: News) => hear(news));
  },
  onShow: show => {
    ipcRenderer.on('show', (_, id: string) => show(id));
  },
  onFolder: come => {
    ipcRenderer.on('folder', () => come());
  }
};
contextBridge.exposeInMainWorld('kit', bridge);
