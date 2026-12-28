const { MicrosoftAuth, MicrosoftErrorCode } = require('helios-core/microsoft')
const { RestResponseStatus } = require('helios-core/common')

const MESSAGES = {
    [MicrosoftErrorCode.NO_PROFILE]: '이 계정에는 마인크래프트 자바 에디션이 없어요. 구매한 계정으로 로그인해 주세요.',
    [MicrosoftErrorCode.NO_XBOX_ACCOUNT]: 'Xbox 프로필이 없는 계정이에요. minecraft.net에 한 번 로그인해서 만든 뒤 다시 시도해 주세요.',
    [MicrosoftErrorCode.XBL_BANNED]: '이 계정의 국가에서는 Xbox Live를 쓸 수 없어요.',
    [MicrosoftErrorCode.UNDER_18]: '미성년자 계정이에요. 보호자 계정의 가족 그룹에 추가한 뒤 다시 시도해 주세요.'
}

function unwrap(res) {
    if (res.responseStatus === RestResponseStatus.SUCCESS) return res.data
    const known = MESSAGES[res.microsoftErrorCode]
    throw Object.assign(new Error(known ?? '마이크로소프트 로그인에 실패했어요. 잠시 뒤 다시 시도해 주세요.'), {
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
        if (e.status === 403) throw new Error('직접 로그인은 아직 Mojang 승인을 기다리는 중이에요. 로그아웃된 상태로 두면 공식 런처로 플레이할 수 있어요.')
        throw e
    }
    const profile = unwrap(await MicrosoftAuth.getMCProfile(mc.access_token))
    return { name: profile.name, uuid: profile.id, accessToken: mc.access_token, refreshToken: ms.refresh_token }
}

module.exports = { login }
