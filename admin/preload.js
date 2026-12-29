const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('admin', {
    ...Object.fromEntries(['notice', 'setNotice', 'server', 'setServer', 'launcher', 'release', 'pack', 'applyPack', 'openMods', 'findMod', 'note', 'revert', 'putBack'].map(name => [name, arg => ipcRenderer.invoke(name, arg)])),
    onSay: fn => ipcRenderer.on('say', (_, text) => fn(text))
})
