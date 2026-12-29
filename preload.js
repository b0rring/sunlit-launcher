const { contextBridge, ipcRenderer } = require('electron')

const calls = ['refresh', 'state', 'play', 'checkManual', 'repair', 'status', 'settings', 'login', 'logout', 'skin', 'openFolder', 'openLog', 'openPage', 'notice', 'installUpdate']
contextBridge.exposeInMainWorld('launcher', {
    ...Object.fromEntries(calls.map(name => [name, arg => ipcRenderer.invoke(name, arg)])),
    onUpdate: fn => ipcRenderer.on('update', (_, version) => fn(version)),
    onProgress: fn => ipcRenderer.on('progress', (_, p) => fn(p))
})
