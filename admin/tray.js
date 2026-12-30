const { Menu, Notification, Tray, nativeImage } = require('electron')
const fs = require('fs')

const STATUS_KO = {
    stopped: '꺼짐',
    starting: '시작 중',
    running: '실행 중',
    stopping: '종료 중',
    crashed: '오류 종료',
    external: '외부 실행 중',
    unavailable: '사용 불가'
}

class AppTray {
    constructor({ paths, getWindow, processManager, onQuitAll }) {
        this.paths = paths
        this.getWindow = getWindow
        this.processManager = processManager
        this.onQuitAll = onQuitAll
        this.tray = null
        this.shownHideTip = false
        this.onlineText = ''
    }

    init() {
        const iconPath = this.paths.files.trayIcon
        let icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
        if (!icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 })
        this.tray = new Tray(icon)
        this.tray.setToolTip('Sunriffle 서버 관리')
        this.tray.on('click', () => this.showWindow())
        this.refreshMenu()
    }

    showWindow(tabId = null) {
        const win = this.getWindow()
        if (!win || win.isDestroyed()) return
        if (!win.isVisible()) win.show()
        if (win.isMinimized()) win.restore()
        win.focus()
        if (tabId) win.webContents.send('app:focusTab', tabId)
    }

    setOnlineText(text) {
        if (this.onlineText === text) return
        this.onlineText = text
        this.refreshMenu()
    }

    refreshMenu() {
        if (!this.tray) return
        const st = this.processManager.getState()
        const srvLabel = `마인크래프트: ${STATUS_KO[st.server.status] || st.server.status}${this.onlineText ? ` (${this.onlineText})` : ''}`
        const botLabel = `디스코드 봇: ${STATUS_KO[st.bot.status] || st.bot.status}`
        this.tray.setToolTip(`Sunriffle 서버 관리\n${srvLabel}\n${botLabel}`)
        const menu = Menu.buildFromTemplate([
            { label: '관리 창 열기', click: () => this.showWindow() },
            { type: 'separator' },
            { label: srvLabel, enabled: false },
            { label: botLabel, enabled: false },
            { type: 'separator' },
            { label: '서버와 봇 안전 종료 후 앱 닫기', click: () => this.onQuitAll() }
        ])
        this.tray.setContextMenu(menu)
    }

    notifyHiddenOnce() {
        if (this.shownHideTip) return
        this.shownHideTip = true
        this._notify('Sunriffle 서버 관리', '서버가 계속 실행 중입니다. 트레이 아이콘을 클릭해 창을 다시 열 수 있습니다.')
    }

    notifyCrash(target) {
        const win = this.getWindow()
        if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return
        const name = target === 'server' ? '마인크래프트 서버' : '디스코드 봇'
        this._notify(`${name} 오류 종료`, '예기치 않게 종료되었습니다. 클릭해서 오류 로그를 확인하세요.', () => this.showWindow('console'))
    }

    _notify(title, body, onClick = null) {
        try {
            if (!Notification.isSupported()) return
            const n = new Notification({ title, body })
            if (onClick) n.on('click', onClick)
            n.show()
        } catch {}
    }

    destroy() {
        if (this.tray) {
            this.tray.destroy()
            this.tray = null
        }
    }
}

module.exports = { AppTray, STATUS_KO }
