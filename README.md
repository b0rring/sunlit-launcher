# Sunlit Launcher

선릿밸리 서버용 런처 (Windows). 모드팩을 설치·업데이트하고 게임을 켠다.

## 동작

1. `packUrl`의 `pack.json`을 받아 게임 폴더와 비교하고, 바뀐 파일만 받는다.
2. 팩에서 빠진 파일은 지운다. 유저가 직접 넣은 모드와 바꾼 설정은 그대로 둔다. 팩 쪽 설정이 바뀌면 그 파일만 덮어쓴다.
3. Java 17과 Forge를 자동으로 준비한다.
4. Microsoft 로그인을 했으면 바로 실행한다. 안 했으면 공식 런처에 "선릿밸리" 프로필을 만들고 공식 런처를 연다.

## 설정 (`launcher.config.json`)

- `packUrl`: `pack.json` 주소. 시험할 때는 환경 변수 `SUNLIT_PACK_URL`로 바꿀 수 있다.
- `azureClientId`: 비어 있으면 로그인 버튼이 숨겨지고 항상 공식 런처로 실행한다.
- `curseforgeApiKey`: CurseForge 다운로드용 키. 공개 저장소에 올리지 않는다.

## 새 팩 배포

```
node tools/make-pack.js --client <클라이언트 zip> --lock <pakku-lock.json> --forge <forge-installer.jar> --out pack-out --server 주소:포트 --notice 공지.txt
```

그다음 올린다.

```
node tools/publish-pack.js
```

팩 파일은 이 저장소의 `pack` 브랜치에 있다. 이 브랜치는 커밋 하나로만 되어 있고 `pack.json`, 지금 zip, 직전 버전 zip을 담는다. 올릴 때마다 그 커밋을 통째로 바꾸므로 강제 push는 `pack` 브랜치에만 하고 `main`에는 절대 하지 않는다. 내용을 바꾸면 팩 버전도 올려야 한다. 다 올린 뒤 런처에 보이기까지 몇 분 걸릴 수 있다.

## 새 런처 배포

`package.json`의 `version`을 올리고 `npm run dist`를 실행한다. `v0.1.0` 같은 태그로 일반 릴리스를 만들고 `dist` 안의 설치 파일(`.exe`), `.exe.blockmap`, `latest.yml`을 함께 올린다. 런처는 켤 때 새 버전을 확인해서 뒤에서 받고, 끌 때 설치한다.

공지 파일의 첫 줄은 런처에서 큰 제목으로, 나머지는 본문으로 나온다. 첫 줄은 짧게 쓴다.

## 개발

`npm install`, `npm test`, `npm start`, `npm run dist` (Windows 설치 파일).

설치·다운로드 엔진 일부는 [helios-core](https://github.com/dscalzi/helios-core)(LGPL-3.0), 글꼴은 IBM Plex Sans KR과 로고의 Jua(둘 다 OFL-1.1)을 쓴다.
