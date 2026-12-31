# Sunriffle Launcher

Sunriffle(볕여울) 서버용 런처 (Windows). 모드팩을 설치하고 업데이트한 뒤 게임을 켠다. 무료이고 비상업적이며, 정품 Microsoft 계정만 지원한다. 오프라인(비정품) 계정은 지원하지 않는다.

A free, non-commercial Windows launcher for players of one community server (Minecraft: Java Edition 1.20.1). It installs and updates the server's modpack and starts the game.

- Only Microsoft accounts that own Minecraft: Java Edition can play. Offline accounts are not supported.
- Sign-in happens on Microsoft's own login page. The launcher never sees the password.
- The refresh token is encrypted with Windows' built-in protection and stays on the player's PC. Tokens are sent only to Microsoft, Xbox and Minecraft services.

Sunriffle 모드팩은 [Society: Sunlit Valley](https://github.com/Chakyl/society-sunlit-valley) 4.2.2(GPL-3.0) 기반이다.

NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

## 동작

1. `packUrl`의 `pack.json`을 받아 게임 폴더와 비교하고, 바뀐 파일만 받는다.
2. 팩에서 빠진 파일은 지운다. 유저가 직접 넣은 모드와 바꾼 설정은 그대로 둔다. 팩 쪽 설정이 바뀌면 그 파일만 덮어쓴다.
3. Java 17과 Forge를 자동으로 준비한다.
4. Microsoft 로그인을 했으면 바로 실행한다. 안 했으면 공식 런처에 "Sunriffle" 프로필을 만들고 공식 런처를 연다.
5. 게임은 항상 서버로 바로 접속하고, 서버에서 나오면 꺼진다. 런처가 넘기는 `-Dsunriffle.exitOnLeave=true`를 sunrifflecore 모드가 보고 끄므로, 이 기능이 든 모드(0.21.0부터)가 있어야 한다.

## 설정 (`launcher.config.json`)

- `packUrl`: `pack.json` 주소. 시험할 때는 환경 변수 `SUNRIFFLE_PACK_URL`로 바꿀 수 있다.
- `noticeUrl`: 공지 파일 주소. 시험할 때는 `SUNRIFFLE_NOTICE_URL`로 바꿀 수 있다.
- `azureClientId`: 비어 있으면 메인 화면의 로그인 버튼이 숨겨지고 항상 공식 런처로 실행한다.
- `curseforgeApiKey`: CurseForge 다운로드용 키. 공개 저장소에 올리지 않는다.

`appId`, `name`, `executableName`, 데이터 폴더(`%APPDATA%\Sunriffle Launcher`), 공식 런처 프로필 ID(`sunriffle`)는 더 바꾸지 않는다. 바꾸면 이미 설치한 유저의 게임과 자동 업데이트가 끊긴다.

런처를 지우면 데이터 폴더, 업데이트 파일, 공식 런처에 만든 프로필까지 지운다 (`build/installer.nsh`, `src/cleanup.js`). 업데이트할 때는 지우지 않는다. 둘 다 `installer-test.yml`이 Windows에서 실제로 설치해 확인한다.

## 직접 운영하기

서버 콘솔과 서버 설정 파일 관리는 **ServerDesk**에서 담당하고, 모드팩/런처/공지/서버 주소 배포는 **Sunriffle 런처** 상단의 **관리자** 탭에 통합되어 있다. (`%APPDATA%\Sunriffle Launcher\admin.json`에 로컬 `launcher` 저장소 경로가 연결된 관리자 PC에서만 **플레이 / 관리자** 탭이 표시되며, 일반 유저에게는 보이지 않는다.)

- **모드팩 배포**: `모드팩\mods` 폴더에 jar를 넣거나 빼면 팩 원본과 견줘서 보여 준다. 추가한 모드의 적용 대상(서버와 게임 / 게임만 / 서버만)이나 CurseForge 주소를 지정하고, 뺀 모드를 되돌릴 수 있다. **서버와 런처에 적용 및 게시**를 누르면 월드를 `월드 백업`에 복사하고, 서버와 게임을 원본으로 되돌린 뒤 새 팩(`update.bat`)이 있으면 적용하고, 바꾼 모드를 다시 얹어서 런처에 올린다. 모드를 바꾼 버전은 `sv-0.21.0+3`처럼 쓴다. 원본 jar와 기록은 `pack-state`에 있다.
  - Modrinth에 같은 파일이 있으면 그 주소로 받게 하고, 없으면 CurseForge 페이지에서 직접 받게 한다. 모드 파일을 이 저장소에 올리지 않는다.
  - 뺄 수 있는 모드는 `admin/removable.json`에 있는 것뿐이다. 새 팩을 낼 때 함께 확인한다.
  - 적용 전 ServerDesk에서 서버를 먼저 끈다. `private.txt`에 적은 말이나 로그인한 닉네임이 zip에 있으면 멈춘다. 이 파일은 저장소에 올라가지 않는다.
- **런처 배포**: **새 버전 배포**를 누르면 버전을 올리고 태그를 단다. GitHub가 설치 파일을 만들어 [릴리스](https://github.com/b0rring/sunriffle-launcher/releases/latest)에 올린다. 이미 설치한 런처는 켤 때 새 버전을 받고, 업데이트 버튼을 누르거나 런처를 끌 때 바뀐다.
- **공지 관리**: 제목과 내용을 작성/수정/삭제할 수 있다. 새 공지는 `notices.json`과 `notice.txt`에 반영되어 런처에 10분 안에 나온다.
- **서버 주소 및 경로**: 런처가 상태를 보여 주고 접속하는 주소(`server.txt`)를 수정하고, 로컬 배포 폴더(`모드팩`, `client`, `update`, `server`, `월드 백업`)를 바로 열 수 있다.

다른 PC에서는 [notice.txt](https://github.com/b0rring/sunriffle-launcher/edit/main/notice.txt)를 고치거나 [런처 배포](https://github.com/b0rring/sunriffle-launcher/actions/workflows/release.yml)의 **Run workflow**를 눌러도 된다.

팩 파일은 이 저장소의 `pack` 브랜치에 있다. 이 브랜치는 커밋 하나로만 되어 있고 `pack.json`, 지금 zip, 직전 버전 zip을 담는다. 올릴 때마다 그 커밋을 통째로 바꾸므로 강제 push는 `pack` 브랜치에만 하고 `main`에는 절대 하지 않는다.

## 개발

`npm install`, `npm test`, `npm start`, `npm run dist` (Windows 설치 파일).

설치와 다운로드 엔진 일부는 [helios-core](https://github.com/dscalzi/helios-core)(LGPL-3.0), 글꼴은 IBM Plex Sans KR과 로고의 Outfit(둘 다 OFL-1.1)을 쓴다.
