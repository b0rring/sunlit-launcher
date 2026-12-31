const { contextBridge, ipcRenderer } = require('electron')

const calls = [
    'refresh', 'state', 'play', 'checkManual', 'repair', 'status', 'settings', 'login', 'logout', 'skin',
    'openFolder', 'openLog', 'openPage', 'notice', 'installUpdate', 'updatePack', 'checkUpdate', 'uninstall',
    'adminOverview', 'adminCreateNotice', 'adminUpdateNotice', 'adminDeleteNotice',
    'adminSetServer', 'adminReleaseLauncher', 'adminPackStatus', 'adminPackNote', 'adminPackPutBack',
    'adminPackRevert', 'adminApplyPack', 'adminFindMod', 'adminOpenRepoLink', 'adminOpenDir', 'adminOpenPackDir'
]
contextBridge.exposeInMainWorld('launcher', {
    ...Object.fromEntries(calls.map(name => [name, arg => ipcRenderer.invoke(name, arg)])),
    onDownload: fn => ipcRenderer.on('download', (_, percent) => fn(percent)),
    onUpdate: fn => ipcRenderer.on('update', (_, version) => fn(version)),
    onProgress: fn => ipcRenderer.on('progress', (_, p) => fn(p)),
    onGameCrash: fn => ipcRenderer.on('gameCrashed', () => fn()),
    onAdminStatus: fn => ipcRenderer.on('adminStatus', (_, text) => fn(text))
})
