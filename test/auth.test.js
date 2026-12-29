const test = require('node:test')
const assert = require('node:assert')
const { fetchSkin } = require('../src/auth')

test('스킨은 Mojang 주소에서만 https로 받는다', async t => {
    let skin = 'http://textures.minecraft.net/texture/abc'
    const seen = []
    t.mock.method(globalThis, 'fetch', async url => {
        seen.push(String(url))
        if (seen.at(-1).includes('/users/')) return Response.json({ id: 'u1' })
        if (seen.at(-1).includes('/profile/')) {
            const textures = skin ? { SKIN: { url: skin } } : {}
            return Response.json({ properties: [{ name: 'textures', value: Buffer.from(JSON.stringify({ textures })).toString('base64') }] })
        }
        return new Response('png')
    })
    assert.equal(await fetchSkin('Tester'), 'data:image/png;base64,cG5n')
    assert.equal(seen.at(-1), 'https://textures.minecraft.net/texture/abc')
    skin = null
    assert.equal(await fetchSkin('Tester'), null)
    skin = 'http://evil.example/x'
    await assert.rejects(fetchSkin('Tester'), /잘못된 스킨 주소/)
})
