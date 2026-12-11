; Adds resources\bin (ns.cmd) to the current user's PATH and tab completion to their PowerShell
; profiles on install, and removes both on uninstall.
!include "StrFunc.nsh"
; Each build pass (installer, uninstaller) declares only what it uses: unused functions are errors.
!ifdef BUILD_UNINSTALLER
  ${UnStrRep}
!else
  ${StrStr}
!endif

; Per-user, no admin rights, and no "for all users / only for me" page: electron-builder's install
; mode page calls this and, with $isForceCurrentInstall set, picks the current user and skips itself.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The wizard: Welcome, Install, AI programs, Finish. Expanded by electron-builder's assisted
; installer only in the installer pass, so the uninstaller pass never sees the page functions.
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Welcome to Night Shift"
  !define MUI_WELCOMEPAGE_TEXT "Night Shift will be installed for your user account only. No administrator rights are needed.$\r$\n$\r$\nClick Next to continue."
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customFinishPage
  !include "${BUILD_RESOURCES_DIR}\programs.nsh"
  Var /GLOBAL ccStatus
  Var /GLOBAL ccSteps
  Var /GLOBAL ccLink
  Var /GLOBAL cxStatus
  Var /GLOBAL cxSteps
  Var /GLOBAL cxLink
  Var /GLOBAL progNote

  ; Runs the installed `ns programs` (the app's own check) and shows what it found. Night Shift
  ; never downloads or installs either program; this only shows how.
  Function ProgramsRefresh
    InitPluginsDir
    Delete "$PLUGINSDIR\programs.ini"
    nsExec::Exec '"$INSTDIR\resources\bin\ns.cmd" programs --fresh --ini "$PLUGINSDIR\programs.ini"'
    Pop $0
    ${If} $0 != "0"
    ${OrIfNot} ${FileExists} "$PLUGINSDIR\programs.ini"
      ${NSD_SetText} $ccStatus "${CLAUDE_CODE_TITLE}: not checked"
      ${NSD_SetText} $cxStatus "${CODEX_TITLE}: not checked"
      ShowWindow $ccSteps ${SW_HIDE}
      ShowWindow $ccLink ${SW_HIDE}
      ShowWindow $cxSteps ${SW_HIDE}
      ShowWindow $cxLink ${SW_HIDE}
      ${NSD_SetText} $progNote "Couldn't check; Night Shift will check again when it starts."
      Return
    ${EndIf}
    ${NSD_SetText} $progNote ""
    ReadINIStr $1 "$PLUGINSDIR\programs.ini" "claude-code" "found"
    ReadINIStr $2 "$PLUGINSDIR\programs.ini" "claude-code" "version"
    ${If} $1 == "1"
      ${NSD_SetText} $ccStatus "${CLAUDE_CODE_TITLE}: Found ($2)"
      ShowWindow $ccSteps ${SW_HIDE}
      ShowWindow $ccLink ${SW_HIDE}
    ${Else}
      ${NSD_SetText} $ccStatus "${CLAUDE_CODE_TITLE}: Not installed"
      ShowWindow $ccSteps ${SW_SHOW}
      ShowWindow $ccLink ${SW_SHOW}
    ${EndIf}
    ReadINIStr $1 "$PLUGINSDIR\programs.ini" "codex" "found"
    ReadINIStr $2 "$PLUGINSDIR\programs.ini" "codex" "version"
    ${If} $1 == "1"
      ${NSD_SetText} $cxStatus "${CODEX_TITLE}: Found ($2)"
      ShowWindow $cxSteps ${SW_HIDE}
      ShowWindow $cxLink ${SW_HIDE}
    ${Else}
      ${NSD_SetText} $cxStatus "${CODEX_TITLE}: Not installed"
      ShowWindow $cxSteps ${SW_SHOW}
      ShowWindow $cxLink ${SW_SHOW}
    ${EndIf}
  FunctionEnd

  Function ProgramsOpenClaude
    ExecShell "open" "${CLAUDE_CODE_URL}"
  FunctionEnd

  Function ProgramsOpenCodex
    ExecShell "open" "${CODEX_URL}"
  FunctionEnd

  Function ProgramsCheckAgain
    Call ProgramsRefresh
  FunctionEnd

  Function ProgramsPage
    ; Silent installs (including Update Now and winget) and updates show no pages.
    ${If} ${Silent}
      Abort
    ${EndIf}
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "AI programs" "Claude Code and Codex are optional."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 20u "Night Shift uses AI programs you install yourself. Both are optional: you can also use an API key."
    Pop $0
    ${NSD_CreateLabel} 0 24u 100% 10u ""
    Pop $ccStatus
    ${NSD_CreateLabel} 8u 34u 92% 18u "${CLAUDE_CODE_STEPS}"
    Pop $ccSteps
    ${NSD_CreateLink} 8u 52u 80u 10u "Install instructions"
    Pop $ccLink
    ${NSD_OnClick} $ccLink ProgramsOpenClaude
    ${NSD_CreateLabel} 0 68u 100% 10u ""
    Pop $cxStatus
    ${NSD_CreateLabel} 8u 78u 92% 18u "${CODEX_STEPS}"
    Pop $cxSteps
    ${NSD_CreateLink} 8u 96u 80u 10u "Install instructions"
    Pop $cxLink
    ${NSD_OnClick} $cxLink ProgramsOpenCodex
    ${NSD_CreateButton} 0 114u 60u 14u "Check again"
    Pop $0
    ${NSD_OnClick} $0 ProgramsCheckAgain
    ${NSD_CreateLabel} 66u 117u 70% 10u ""
    Pop $progNote
    Call ProgramsRefresh
    nsDialogs::Show
  FunctionEnd

  ; Never blocks Next.
  Function ProgramsLeave
  FunctionEnd

  Page custom ProgramsPage ProgramsLeave

  ; electron-builder's own finish page, re-created: start the app (with --updated after an update).
  Function StartApp
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${Else}
      StrCpy $1 ""
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend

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
