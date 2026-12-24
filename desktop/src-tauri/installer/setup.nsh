!define HL_SOURCE "${__FILEDIR__}"
!define HL_NET "$%WINDIR%\Microsoft.NET\Framework\v4.0.30319"
!system '"${HL_NET}\csc.exe" /nologo /target:winexe /optimize+ /codepage:65001 /out:HappyLogSetup.exe /win32icon:"${HL_SOURCE}\..\icons\icon.ico" /resource:"${HL_SOURCE}\Setup.xaml",Setup.xaml /reference:"${HL_NET}\WPF\WindowsBase.dll" /reference:"${HL_NET}\WPF\PresentationCore.dll" /reference:"${HL_NET}\WPF\PresentationFramework.dll" /reference:System.Xaml.dll "${HL_SOURCE}\Setup.cs"' = 0

Page custom HappyLogSetup
Function HappyLogSetup
  ${GetOptions} $CMDLINE "/P" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}
  StrCpy $1 ""
  ${GetOptions} $CMDLINE "/NS" $0
  ${IfNot} ${Errors}
    StrCpy $1 "/NS"
  ${EndIf}
  InitPluginsDir
  File "/oname=$PLUGINSDIR\HappyLogSetup.exe" "HappyLogSetup.exe"
  ClearErrors
  ExecWait '"$PLUGINSDIR\HappyLogSetup.exe" "$EXEPATH" "$INSTDIR\." $1' $0
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "无法启动安装界面，请检查 .NET Framework 或重新下载安装包。"
    SetErrorLevel 2
  ${Else}
    SetErrorLevel $0
  ${EndIf}
  Quit
FunctionEnd

Var HappyLogCopyStarted
Function .onInstFailed
  ${GetOptions} $CMDLINE "/HLUI" $0
  ${IfNot} ${Errors}
  ${AndIf} $HappyLogCopyStarted != 1
    SetErrorLevel 11
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  StrCpy $HappyLogCopyStarted 1
  ${GetOptions} $CMDLINE "/HLUI" $0
  ${IfNot} ${Errors}
    nsis_tauri_utils::FindProcessCurrentUser "${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 0
      SetErrorLevel 10
      Abort
    ${EndIf}
  ${EndIf}
  ClearErrors
!macroend
