const { MicrosoftAuth, MicrosoftErrorCode } = require('helios-core/microsoft')
const { RestResponseStatus } = require('helios-core/common')

const MESSAGES = {
    [MicrosoftErrorCode.NO_PROFILE]: '마인크래프트 자바 에디션을 산 계정으로 로그인해 주세요.',
    [MicrosoftErrorCode.NO_XBOX_ACCOUNT]: 'Xbox 프로필이 없어요. minecraft.net에 한 번 로그인한 뒤 다시 시도해 주세요.',
    [MicrosoftErrorCode.XBL_BANNED]: '이 계정의 국가에서는 Xbox Live를 쓸 수 없어요.',
    [MicrosoftErrorCode.UNDER_18]: '미성년자 계정은 보호자의 가족 그룹에 추가해야 해요.'
}

function unwrap(res) {
    if (res.responseStatus === RestResponseStatus.SUCCESS) return res.data
    const known = MESSAGES[res.microsoftErrorCode]
    throw Object.assign(new Error(known ?? '잠시 뒤 다시 시도해 주세요.'), {
        status: res.error?.response?.statusCode
    })
}

// code는 로그인 창에서 받은 인증 코드, 또는 저장해 둔 refresh token.
async function login(code, isRefresh, clientId) {
    const ms = unwrap(await MicrosoftAuth.getAccessToken(code, isRefresh, clientId))
    const xsts = unwrap(await MicrosoftAuth.getXSTSToken(unwrap(await MicrosoftAuth.getXBLToken(ms.access_token))))
    let mc
    try {
        mc = unwrap(await MicrosoftAuth.getMCAccessToken(xsts))
    } catch (e) {
        if (e.status === 403) throw new Error('Mojang 승인을 기다리는 중이에요. 지금은 로그인 없이 플레이를 눌러 주세요.')
        throw e
    }
    const profile = unwrap(await MicrosoftAuth.getMCProfile(mc.access_token))
    return { name: profile.name, uuid: profile.id, accessToken: mc.access_token, refreshToken: ms.refresh_token }
}

// 닉네임으로 공개 프로필의 스킨을 받아 data 주소로 돌려준다. 기본 스킨이면 null일 수 있다.
async function fetchSkin(name) {
    const get = async url => {
        const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
        if (!res.ok) throw new Error(`스킨을 받지 못했어요. (HTTP ${res.status})`)
        return res
    }
    const { id } = await (await get(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`)).json()
    const { properties } = await (await get(`https://sessionserver.mojang.com/session/minecraft/profile/${id}`)).json()
    const { textures } = JSON.parse(Buffer.from(properties.find(p => p.name === 'textures').value, 'base64'))
    if (!textures.SKIN) return null
    const url = new URL(textures.SKIN.url)
    if (url.hostname !== 'textures.minecraft.net') throw new Error(`잘못된 스킨 주소: ${url.hostname}`)
    url.protocol = 'https:'
    return `data:image/png;base64,${Buffer.from(await (await get(url)).arrayBuffer()).toString('base64')}`
}

module.exports = { login, fetchSkin }
