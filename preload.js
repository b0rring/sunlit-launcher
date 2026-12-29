const { contextBridge, ipcRenderer } = require('electron')

const calls = ['refresh', 'state', 'play', 'checkManual', 'repair', 'status', 'settings', 'login', 'logout', 'skin', 'openFolder', 'openLog', 'openPage']
contextBridge.exposeInMainWorld('launcher', {
    ...Object.fromEntries(calls.map(name => [name, arg => ipcRenderer.invoke(name, arg)])),
    onProgress: fn => ipcRenderer.on('progress', (_, p) => fn(p))
})
