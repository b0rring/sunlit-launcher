class NamedLocks {
    constructor() {
        this._held = new Set()
        this._queues = new Map()
    }

    isLocked(name) {
        return this._held.has(name)
    }

    active() {
        return [...this._held]
    }

    async acquire(name) {
        if (!this._held.has(name)) {
            this._held.add(name)
            return () => this._release(name)
        }
        return new Promise(resolve => {
            const list = this._queues.get(name) ?? []
            list.push(() => {
                this._held.add(name)
                resolve(() => this._release(name))
            })
            this._queues.set(name, list)
        })
    }

    _release(name) {
        this._held.delete(name)
        const list = this._queues.get(name)
        if (list && list.length > 0) {
            const next = list.shift()
            if (list.length === 0) this._queues.delete(name)
            next()
        }
    }

    async withLock(name, fn) {
        const release = await this.acquire(name)
        try {
            return await fn()
        } finally {
            release()
        }
    }

    async tryWithLock(name, busyMessage, fn) {
        if (this._held.has(name)) throw new Error(busyMessage || '다른 작업이 끝난 뒤 다시 시도해 주세요.')
        return this.withLock(name, fn)
    }
}

module.exports = { NamedLocks }
