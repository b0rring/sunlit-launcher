const WEEKDAYS = [
    { value: 'MONDAY', label: '월' },
    { value: 'TUESDAY', label: '화' },
    { value: 'WEDNESDAY', label: '수' },
    { value: 'THURSDAY', label: '목' },
    { value: 'FRIDAY', label: '금' },
    { value: 'SATURDAY', label: '토' },
    { value: 'SUNDAY', label: '일' }
]

const CONFIG_SECTIONS = [
    {
        id: 'basic',
        label: '기본',
        fileId: 'serverProperties',
        openTarget: 'serverProperties',
        description: 'server/server.properties 핵심 설정입니다. 저장 후 서버를 재시작하면 적용됩니다.',
        fields: [
            { id: 'server.port', fileId: 'serverProperties', key: 'server-port', label: '서버 포트', type: 'int', min: 1, max: 65535, restartScope: 'server', hint: '기본값 25565' },
            { id: 'server.maxPlayers', fileId: 'serverProperties', key: 'max-players', label: '최대 접속 인원', type: 'int', min: 1, max: 500, restartScope: 'server' },
            { id: 'server.motd', fileId: 'serverProperties', key: 'motd', label: '서버 설명 (MOTD)', type: 'string', maxLength: 120, restartScope: 'server' },
            { id: 'server.difficulty', fileId: 'serverProperties', key: 'difficulty', label: '난이도', type: 'select', options: [
                { value: 'peaceful', label: '평화로움' },
                { value: 'easy', label: '쉬움' },
                { value: 'normal', label: '보통' },
                { value: 'hard', label: '어려움' }
            ], restartScope: 'server' },
            { id: 'server.viewDistance', fileId: 'serverProperties', key: 'view-distance', label: '시야 거리 (청크)', type: 'int', min: 3, max: 32, restartScope: 'server' },
            { id: 'server.simDistance', fileId: 'serverProperties', key: 'simulation-distance', label: '시뮬레이션 거리 (청크)', type: 'int', min: 3, max: 32, restartScope: 'server' },
            { id: 'server.pvp', fileId: 'serverProperties', key: 'pvp', label: '유저 간 공격 (PvP)', type: 'boolean', restartScope: 'server' },
            { id: 'server.whitelist', fileId: 'serverProperties', key: 'white-list', label: '화이트리스트 사용', type: 'boolean', restartScope: 'server' }
        ]
    },
    {
        id: 'memory',
        label: '메모리',
        fileId: 'jvmArgs',
        openTarget: 'jvmArgs',
        description: 'server/user_jvm_args.txt의 메모리(-Xms, -Xmx)만 안전하게 조정합니다. 기존 콘솔 색상 및 JVM 옵션은 유지됩니다.',
        fields: [
            { id: 'jvm.xms', fileId: 'jvmArgs', key: 'xms', label: '최소 메모리 (-Xms)', type: 'ram', presets: ['2G', '4G', '6G', '8G'], restartScope: 'server', hint: '예: 4G 또는 4096M' },
            { id: 'jvm.xmx', fileId: 'jvmArgs', key: 'xmx', label: '최대 메모리 (-Xmx)', type: 'ram', presets: ['4G', '6G', '8G', '12G', '16G'], restartScope: 'server', hint: 'PC 전체 메모리의 80% 이하 권장' }
        ]
    },
    {
        id: 'voicechat',
        label: '보이스 챗',
        fileId: 'voicechatConfig',
        openTarget: 'voicechatConfig',
        description: 'Simple Voice Chat UDP 설정입니다. 외부 접속을 위해 공유기 UDP 포트 포워딩을 함께 열어 주세요.',
        fields: [
            { id: 'vc.port', fileId: 'voicechatConfig', key: 'port', label: '보이스 UDP 포트', type: 'voicePort', restartScope: 'server', hint: '예: 712 또는 24454 (-1은 서버 포트 공용)' },
            { id: 'vc.bindAddress', fileId: 'voicechatConfig', key: 'bind_address', label: '바인드 주소', type: 'string', maxLength: 64, restartScope: 'server', hint: '외부 접속 허용 시 비워 두거나 * 입력' },
            { id: 'vc.voiceHost', fileId: 'voicechatConfig', key: 'voice_host', label: '외부 접속 호스트 (선택)', type: 'string', maxLength: 120, restartScope: 'server', hint: '도메인:포트 강제 지정이 필요할 때만 입력' },
            { id: 'vc.distance', fileId: 'voicechatConfig', key: 'max_voice_distance', label: '최대 음성 거리 (블록)', type: 'float', min: 4, max: 256, step: 1, restartScope: 'server' }
        ]
    },
    {
        id: 'discord',
        label: '디스코드 연동',
        fileId: 'bridgeConfig',
        openTarget: 'bridgeConfig',
        description: '마인크래프트 로컬 HTTP 브리지(127.0.0.1)와 디스코드 봇(.env)의 포트 및 브리지 토큰을 함께 동기화합니다. 비밀 토큰은 안전을 위해 화면에 다시 표시하지 않습니다.',
        fields: [
            { id: 'bridge.enabled', fileId: 'bridgeConfig', section: 'bridge', key: 'enabled', label: '로컬 브리지 사용', type: 'boolean', restartScope: 'server' },
            { id: 'bridge.port', fileId: 'bridgeConfig', section: 'bridge', key: 'port', label: '브리지 로컬 포트', type: 'int', min: 1024, max: 65535, restartScope: 'both', syncBotUrl: true, hint: '기본값 25580 (저장 시 봇 BRIDGE_URL도 동기화)' },
            { id: 'bridge.token', fileId: 'bridgeToken', key: 'token', label: '브리지 공용 토큰 (16자 이상)', type: 'secret', minLength: 16, maxLength: 256, restartScope: 'both', syncBotToken: true, hint: '비워 두면 기존 토큰 유지 (입력 시 서버와 봇 동시 저장)' },
            { id: 'bot.discordToken', fileId: 'botEnv', key: 'DISCORD_BOT_TOKEN', label: '디스코드 봇 토큰', type: 'secret', minLength: 20, maxLength: 256, restartScope: 'bot', hint: '비워 두면 기존 봇 토큰 유지' },
            { id: 'bot.pollInterval', fileId: 'botEnv', key: 'POLL_INTERVAL_MS', label: '채팅 동기화 주기 (ms)', type: 'int', min: 500, max: 10000, restartScope: 'bot', hint: '기본값 1500' }
        ]
    },
    {
        id: 'gameplay',
        label: '게임플레이',
        fileId: 'commonConfig',
        openTarget: 'commonConfig',
        description: 'server/config/sunrifflecore-common.toml 서버 전용 게임 규칙입니다. 팩 업데이트 후에도 여기서 바꾼 서버 설정은 유지됩니다.',
        fields: [
            { id: 'common.pauseSeconds', fileId: 'commonConfig', section: 'dayLength', key: 'pauseSeconds', label: '정오 정지 시간 (초)', type: 'int', min: 0, max: 7200, restartScope: 'server', hint: '1200초 = 하루 40분 (바닐라 20분 + 정지 20분)' },
            { id: 'common.demandEnabled', fileId: 'commonConfig', section: 'demand', key: 'enabled', label: '오늘의 수요 보너스 사용', type: 'boolean', restartScope: 'server' },
            { id: 'common.contestEnabled', fileId: 'commonConfig', section: 'contest', key: 'enabled', label: '주간 품평회 사용', type: 'boolean', restartScope: 'server' },
            { id: 'common.maxBet', fileId: 'commonConfig', section: 'gambling', key: 'maxBet', label: '도박 1회 최대 배팅 (스퍼)', type: 'int', min: 1, max: 1000000, restartScope: 'server' },
            { id: 'common.dailyLimit', fileId: 'commonConfig', section: 'gambling', key: 'dailyLimit', label: '도박 일일 배팅 한도 (스퍼)', type: 'int', min: 0, max: 1000000000, restartScope: 'server' },
            { id: 'common.nickPrice', fileId: 'commonConfig', section: 'social', key: 'nicknamePrice', label: '닉네임 변경 비용 (스퍼)', type: 'int', min: 0, max: 1000000000, restartScope: 'server' },
            { id: 'common.marketMax', fileId: 'commonConfig', section: 'market', key: 'maxListings', label: '거래소 1인 최대 등록 수', type: 'int', min: 1, max: 100, restartScope: 'server' },
            { id: 'common.auctionFee', fileId: 'commonConfig', section: 'auction', key: 'feePercent', label: '경매 수수료 (%)', type: 'int', min: 0, max: 50, restartScope: 'server' },
            { id: 'common.nightDays', fileId: 'commonConfig', section: 'nightMarket', key: 'days', label: '야시장 개장 요일', type: 'weekdays', options: WEEKDAYS, restartScope: 'server', hint: '모두 해제하면 야시장 닫힘' }
        ]
    }
]

function getSection(sectionId) {
    return CONFIG_SECTIONS.find(s => s.id === sectionId) ?? null
}

function getAllFields() {
    return CONFIG_SECTIONS.flatMap(s => s.fields)
}

module.exports = { WEEKDAYS, CONFIG_SECTIONS, getSection, getAllFields }
