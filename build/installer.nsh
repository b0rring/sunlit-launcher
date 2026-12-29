; 유저가 런처를 지울 때만 데이터를 모두 지운다. 업데이트나 덮어 설치도 옛 버전의 제거 프로그램을 --updated로 부르므로 꼭 구분한다.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
    sunriffleCleanup:
    nsExec::Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\resources\app.asar\src\cleanup.js"'
    Pop $0
    ${if} $0 != 0
      MessageBox MB_RETRYCANCEL "게임을 끄고 다시 시도를 눌러 주세요." IDRETRY sunriffleCleanup
      Quit
    ${endIf}
  ${endIf}
!macroend
