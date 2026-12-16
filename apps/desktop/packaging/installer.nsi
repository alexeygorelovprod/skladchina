Unicode true
!include "MUI2.nsh"

!ifndef STAGE
  !error "Передайте путь к собранной программе: makensis -DSTAGE=..."
!endif

Name "Складчина"
!ifndef OUT
  !define OUT "Skladchina-Setup.exe"
!endif
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Skladchina"
RequestExecutionLevel user
ShowInstDetails show

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Установка Складчины"
!define MUI_WELCOMEPAGE_TEXT "Программа поставит кабинет партнёра, локальную базу и сервер. Отдельные Node.js, PostgreSQL и Redis не нужны.$\r$\n$\r$\nНа следующем шаге можно выбрать ярлыки."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Skladchina.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Запустить Складчину"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

Section "Складчина" SecApp
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skladchina" "DisplayName" "Складчина"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skladchina" "UninstallString" "$\"$INSTDIR\Uninstall.exe$\""
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skladchina" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skladchina" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skladchina" "NoRepair" 1
SectionEnd

Section "Ярлык на рабочем столе" SecDesktop
  CreateShortcut "$DESKTOP\Складчина.lnk" "$INSTDIR\Skladchina.exe" "" "$INSTDIR\icon.ico" 0
SectionEnd

Section "Ярлык в меню Пуск" SecStart
  CreateDirectory "$SMPROGRAMS\Складчина"
  CreateShortcut "$SMPROGRAMS\Складчина\Складчина.lnk" "$INSTDIR\Skladchina.exe" "" "$INSTDIR\icon.ico" 0
  CreateShortcut "$SMPROGRAMS\Складчина\Удалить Складчину.lnk" "$INSTDIR\Uninstall.exe"
SectionEnd

LangString DESC_App ${LANG_RUSSIAN} "Кабинет, сервер и локальная база."
LangString DESC_Desktop ${LANG_RUSSIAN} "Значок на рабочем столе текущего пользователя."
LangString DESC_Start ${LANG_RUSSIAN} "Пункт в меню Пуск."

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecApp} $(DESC_App)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} $(DESC_Desktop)
  !insertmacro MUI_DESCRIPTION_TEXT ${SecStart} $(DESC_Start)
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  Delete "$DESKTOP\Складчина.lnk"
  Delete "$SMPROGRAMS\Складчина\Складчина.lnk"
  Delete "$SMPROGRAMS\Складчина\Удалить Складчину.lnk"
  RMDir "$SMPROGRAMS\Складчина"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Skladchina"
SectionEnd
