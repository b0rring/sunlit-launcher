const { contextBridge, ipcRenderer } = require('electron')

const INVOKE_CHANNELS = [
    'app:env',
    'app:quitAll',
    'proc:state',
    'proc:start',
    'proc:stop',
    'proc:restart',
    'proc:kill',
    'proc:command',
    'proc:logs',
    'proc:clearLogs',
    'proc:openLogs',
    'proc:openCrashReport',
    'bridge:status',
    'bridge:players',
    'bridge:announce',
    'bridge:playerAction',
    'config:schema',
    'config:read',
    'config:write',
    'config:openFile',
    'backup:list',
    'backup:create',
    'backup:openDir',
    'notice',
    'setNotice',
    'server',
    'setServer',
    'launcher',
    'release',
    'pack',
    'applyPack',
    'openMods',
    'findMod',
    'note',
    'revert',
    'putBack'
]

function subscribe(channel, fn) {
    const listener = (_, payload) => fn(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
    invoke: (channel, arg) => {
        if (!INVOKE_CHANNELS.includes(channel)) {
            return Promise.resolve({ ok: false, error: `허용되지 않은 채널입니다: ${channel}` })
        }
        return ipcRenderer.invoke(channel, arg)
    },
    onSay: fn => subscribe('say', fn),
    onProcState: fn => subscribe('proc:state', fn),
    onLogBatch: fn => subscribe('proc:logBatch', fn),
    onBridgeMetrics: fn => subscribe('bridge:metrics', fn),
    onFocusTab: fn => subscribe('app:focusTab', fn),
    onToast: fn => subscribe('app:toast', fn)
}

for (const name of INVOKE_CHANNELS) {
    if (!name.includes(':')) {
        api[name] = arg => ipcRenderer.invoke(name, arg)
    }
}

contextBridge.exposeInMainWorld('admin', api)
