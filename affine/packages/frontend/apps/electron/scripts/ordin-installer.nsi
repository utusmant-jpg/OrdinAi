; Use the native x64 stub where available. The x86 Unicode stub also runs on
; Windows on Arm. The installed application and its tools are always native.
!if "${ARCH}" == "x64"
  !if /FileExists "${NSISDIR}\Stubs\lzma_solid-amd64-unicode"
    Target amd64-unicode
  !endif
!endif
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 8
SetDatablockOptimize on
AllowSkipFiles off

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "x64.nsh"

!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Ordin"
!define ROOT "$LOCALAPPDATA\Programs\Ordin"
!define APP "${ROOT}\app"
!define MUI_ICON "..\resources\icons\icon.ico"
!define MUI_UNICON "${MUI_ICON}"
Name "Ordin"
OutFile "${OUTPUT}"
Caption "Install Ordin"
BrandingText "Ordin ${VERSION}   ·   Windows ${ARCH}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "Ordin"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "FileDescription" "Ordin Setup for Windows ${ARCH}"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Ordin"

!ifndef LOCAL_TEST
  !ifndef SIGN_SCRIPT
    !error "Missing Windows signing identity"
  !endif
  !uninstfinalize '"${SIGN_NODE}" "${SIGN_SCRIPT}" "%1"' = 0
!endif

Var Shortcut
Var CheckBox
Var Stage
Var Backup
Var Payload

Page custom Options SaveOptions
!insertmacro MUI_PAGE_INSTFILES
Page custom Finished Launch
!define MUI_UNCONFIRMPAGE_TEXT_TOP "This removes Ordin and its shortcuts for your account. Your cases, original files, chats and settings will stay on this computer."
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!macro Init
  SetShellVarContext current
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0,i 0,w "Local\Ordin.Setup") p .r0 ?e'
  Pop $1
  ${If} $0 == 0
  ${OrIf} $1 == 183
    MessageBox MB_OK|MB_ICONSTOP "Another Ordin installer is open. Close it and try again." /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
!macroend

Function .onInit
  !insertmacro Init
  SetAutoClose true
  !if "${ARCH}" == "ARM64"
    ${Unless} ${IsNativeARM64}
      MessageBox MB_OK|MB_ICONSTOP "This installer needs a Windows PC with an ARM64 processor. Get the Intel or AMD installer from useordin.com." /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndUnless}
  !else
    ${Unless} ${IsNativeAMD64}
      MessageBox MB_OK|MB_ICONSTOP "This installer needs a 64-bit Intel or AMD PC. For Windows on Arm, get the ARM64 installer from useordin.com." /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndUnless}
  !endif
  StrCpy $Shortcut ${BST_CHECKED}
  IfFileExists "${APP}\Uninstall.exe" 0 +3
  IfFileExists "$DESKTOP\Ordin.lnk" +2
  StrCpy $Shortcut ${BST_UNCHECKED}
FunctionEnd

Function un.onInit
  !insertmacro Init
  StrCmp $INSTDIR "${APP}" +3
  SetErrorLevel 1
  Abort
FunctionEnd

Function Options
  !insertmacro MUI_HEADER_TEXT "Install Ordin" "Windows ${ARCH}   ·   Version ${VERSION}"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 6u 100% 26u "Ordin will be available from your Start menu. Your cases and settings will stay where they are."
  Pop $0
  ${NSD_CreateCheckbox} 0 42u 100% 14u "Create a &desktop shortcut"
  Pop $CheckBox
  ${NSD_SetState} $CheckBox $Shortcut
  ${NSD_CreateLabel} 0 90u 100% 12u "Install for this Windows account"
  Pop $0
  ${NSD_CreateLabel} 0 106u 100% 30u "${APP}"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function SaveOptions
  ${NSD_GetState} $CheckBox $Shortcut
FunctionEnd

Function Finished
  !insertmacro MUI_HEADER_TEXT "Ordin is installed" "Windows ${ARCH}   ·   Version ${VERSION}"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 6u 100% 26u "You can open Ordin from the Start menu."
  Pop $0
  ${NSD_CreateCheckbox} 0 42u 100% 14u "&Open Ordin"
  Pop $CheckBox
  ${NSD_Check} $CheckBox
  nsDialogs::Show
FunctionEnd

Function Launch
  ${NSD_GetState} $CheckBox $0
  ${If} $0 == ${BST_CHECKED}
    SetOutPath "${APP}"
    Exec '"${APP}\Ordin.exe"'
  ${EndIf}
FunctionEnd

!macro RemovePayload
  !include "${CLEANUP}"
  Delete "$Payload\Uninstall.exe"
  RMDir "$Payload"
!macroend

!macro EnsureClosed
  IfFileExists "${APP}\Ordin.exe" 0 closed
  ClearErrors
  FileOpen $0 "${APP}\Ordin.exe" a
  IfErrors inuse
  FileClose $0
  Goto closed
  inuse:
  MessageBox MB_OK|MB_ICONSTOP "Close Ordin and try again. Your files are unchanged." /SD IDOK
  SetErrorLevel 1
  Abort
  closed:
!macroend

Section "Ordin"
  !insertmacro EnsureClosed
  ClearErrors
  CreateDirectory "${ROOT}"
  IfErrors failed
  GetTempFileName $Stage "${ROOT}"
  IfErrors failed
  Delete "$Stage"
  SetOutPath "$Stage"
  IfErrors failed
  SetOverwrite on
  File /r "${APP_DIR}\*"
  WriteUninstaller "$Stage\Uninstall.exe"
  IfErrors discard
  SetOutPath "${ROOT}"
  ; Only replace a managed installation. Keep the old app until extraction ends.
  IfFileExists "${APP}\*.*" 0 activate
  IfFileExists "${APP}\Uninstall.exe" 0 discard
  IfFileExists "${APP}\Ordin.exe" 0 discard
  GetTempFileName $Backup "${ROOT}"
  IfErrors discard
  Delete "$Backup"
  Rename "${APP}" "$Backup"
  IfErrors discard
  activate:
  ClearErrors
  Rename "$Stage" "${APP}"
  IfErrors restore
  SetOutPath "${APP}"
  CreateShortcut "$SMPROGRAMS\Ordin.lnk" "${APP}\Ordin.exe"
  ${If} $Shortcut == ${BST_CHECKED}
    CreateShortcut "$DESKTOP\Ordin.lnk" "${APP}\Ordin.exe"
  ${Else}
    Delete "$DESKTOP\Ordin.lnk"
  ${EndIf}
  WriteRegStr HKCU "${REGKEY}" "DisplayName" "Ordin"
  WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REGKEY}" "DisplayIcon" "${APP}\Ordin.exe"
  WriteRegStr HKCU "${REGKEY}" "InstallLocation" "${APP}"
  WriteRegStr HKCU "${REGKEY}" "UninstallString" '$\"${APP}\Uninstall.exe$\"'
  WriteRegStr HKCU "${REGKEY}" "QuietUninstallString" '$\"${APP}\Uninstall.exe$\" /S'
  WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
  StrCmp $Backup "" done
  StrCpy $Payload "$Backup"
  !insertmacro RemovePayload
  Goto done
  restore:
  StrCmp $Backup "" discard
  Rename "$Backup" "${APP}"
  discard:
  SetOutPath "${ROOT}"
  StrCpy $Payload "$Stage"
  !insertmacro RemovePayload
  failed:
  MessageBox MB_OK|MB_ICONSTOP "Ordin could not finish installing. Close Ordin, check available space and try again." /SD IDOK
  SetErrorLevel 1
  Abort
  done:
SectionEnd

Section "Uninstall"
  !insertmacro EnsureClosed
  SetOutPath "$TEMP"
  StrCpy $Payload "${APP}"
  !insertmacro RemovePayload
  RMDir "${ROOT}"
  Delete "$SMPROGRAMS\Ordin.lnk"
  Delete "$DESKTOP\Ordin.lnk"
  DeleteRegKey HKCU "${REGKEY}"
SectionEnd
