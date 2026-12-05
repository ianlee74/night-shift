; Adds resources\bin (ns.cmd) to the current user's PATH and tab completion to their PowerShell
; profiles on install, and removes both on uninstall.
!include "StrFunc.nsh"
; Each build pass (installer, uninstaller) declares only what it uses: unused functions are errors.
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
!else
  ${StrStr}
!endif

!macro customInstall
  ReadRegStr $0 HKCU "Environment" "Path"
  ${StrStr} $1 "$0" "$INSTDIR\resources\bin"
  ${If} $1 == ""
    ${If} $0 == ""
      WriteRegExpandStr HKCU "Environment" "Path" "$INSTDIR\resources\bin"
    ${Else}
      WriteRegExpandStr HKCU "Environment" "Path" "$0;$INSTDIR\resources\bin"
    ${EndIf}
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  ${EndIf}
  ; Tab completion in the PowerShell profiles (on by default). A failure never stops the install.
  nsExec::Exec '"$INSTDIR\resources\bin\ns.cmd" completion install --documents "$DOCUMENTS"'
  Pop $0
!macroend

!macro customUnInstall
  ; Runs before the files are removed, so ns.cmd is still there.
  nsExec::Exec '"$INSTDIR\resources\bin\ns.cmd" completion uninstall --documents "$DOCUMENTS"'
  Pop $0
  ReadRegStr $0 HKCU "Environment" "Path"
  ${UnStrRep} $0 "$0" ";$INSTDIR\resources\bin" ""
  ${UnStrRep} $0 "$0" "$INSTDIR\resources\bin;" ""
  ${UnStrRep} $0 "$0" "$INSTDIR\resources\bin" ""
  WriteRegExpandStr HKCU "Environment" "Path" "$0"
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend
