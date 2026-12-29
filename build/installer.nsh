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

; 0.4.0까지는 appId가 달라서 Windows가 다른 프로그램으로 본다. 옛 런처를 지워 둘이 남지 않게 한다. 옛 제거 프로그램은 데이터를 지우지 않는다.
!macro customInstall
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\3b73c224-808b-505e-82e5-6936ac7e1ee6" QuietUninstallString
  ${if} $0 != ""
    ExecWait '$0'
  ${endIf}
!macroend
